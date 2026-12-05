package room

import (
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// Queue rules. All functions here are pure state transitions on *Room: no I/O, no locking.
// The hub's per-room actor goroutine is the only caller, which serializes access.

// Song kinds from the YouTube Music catalog.
const (
	KindSong  = "song"  // official audio track (YouTube Music "ATV")
	KindVideo = "video" // official music video ("OMV")
)

// AllowedSongLimits are the host's "songs per person" choices; 0 means unlimited (the default).
var AllowedSongLimits = []int{0, 1, 2, 3, 5, 10}

const (
	RecentlyPlayedMax = 150 // a long memory keeps autoplay from repeating itself
	// DislikedMax caps the host's dislike list.
	DislikedMax = 500
	// HistoryMax: how many played songs the "Played" list keeps.
	HistoryMax     = 50
	MaxSongSeconds = 600
	maxSongText    = 200
)

// Rule error codes, shared with the WebSocket protocol.
const (
	CodeQueueLocked    = "queue_locked"
	CodeCapReached     = "cap_reached"
	CodeAlreadyPlaying = "already_playing"
	CodeAlreadyVoted   = "already_voted"
	CodeItemNotFound   = "item_not_found"
	CodeInvalidSong    = "invalid_song"
	CodeInvalidLimit   = "invalid_message"
	CodeVideosDisabled = "videos_disabled"
)

// RuleError is a rejected action with a client-facing code.
type RuleError struct {
	Code    string
	Message string
}

func (e *RuleError) Error() string { return e.Code + ": " + e.Message }

func ruleErr(code, msg string) error { return &RuleError{Code: code, Message: msg} }

// Actor is whoever performs an action.
type Actor struct {
	GuestID     string
	Nickname    string
	IsHost      bool
	IsModerator bool // promoted by the host: exempt from the song limit and the lock, like the host
}

var videoIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)

// ValidateSong checks client-supplied song metadata. Clients send songs from search results,
// but nothing stops a modified client, so every field is bounded.
func ValidateSong(s Song) error {
	switch {
	case !videoIDRe.MatchString(s.VideoID):
		return ruleErr(CodeInvalidSong, "invalid videoId")
	case strings.TrimSpace(s.Title) == "" || utf8.RuneCountInString(s.Title) > maxSongText:
		return ruleErr(CodeInvalidSong, "invalid title")
	case utf8.RuneCountInString(s.Artist) > maxSongText:
		return ruleErr(CodeInvalidSong, "invalid artist")
	case s.DurationSeconds < 1 || s.DurationSeconds > MaxSongSeconds:
		return ruleErr(CodeInvalidSong, "songs must be at most 10 minutes long")
	case !validThumbnail(s.Thumbnail):
		return ruleErr(CodeInvalidSong, "invalid thumbnail")
	case s.Kind != "" && s.Kind != KindSong && s.Kind != KindVideo:
		return ruleErr(CodeInvalidSong, "invalid kind")
	case s.ArtistID != "" && !artistIDRe.MatchString(s.ArtistID):
		return ruleErr(CodeInvalidSong, "invalid artistId")
	}
	return nil
}

var artistIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func validThumbnail(raw string) bool {
	if raw == "" {
		return true
	}
	if len(raw) > 1000 {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" {
		return false
	}
	h := strings.ToLower(u.Hostname())
	return h == "i.ytimg.com" || strings.HasSuffix(h, ".googleusercontent.com") || strings.HasSuffix(h, ".ggpht.com")
}

// AddSong handles a guest's request:
//   - already playing     -> already_playing
//   - already requested   -> counts as an upvote (already_voted if they voted)
//   - queued as autoplay  -> promoted to a real request by this guest (limit/lock apply)
//   - new                 -> added with the adder's vote (limit/lock apply)
//
// The host is exempt from the song limit and the lock; their songs are marked ByHost.
func (r *Room) AddSong(a Actor, s Song, now time.Time, newID func() string) error {
	s.Title = strings.TrimSpace(s.Title)
	s.Artist = strings.TrimSpace(s.Artist)
	if err := ValidateSong(s); err != nil {
		return err
	}
	if r.NowPlaying != nil && r.NowPlaying.Song.VideoID == s.VideoID {
		return ruleErr(CodeAlreadyPlaying, "that song is playing right now")
	}
	if i := r.indexByVideo(s.VideoID); i >= 0 {
		it := &r.Queue[i]
		if !it.IsAutoplay {
			if slices.Contains(it.Voters, a.GuestID) {
				return ruleErr(CodeAlreadyVoted, "you already voted for that song")
			}
			it.Voters = append(it.Voters, a.GuestID)
			it.RemoveVoters = slices.DeleteFunc(it.RemoveVoters, func(v string) bool { return v == a.GuestID })
			r.SortQueue()
			return nil
		}
		if err := r.checkCanRequest(a); err != nil {
			return err
		}
		if err := r.checkVotedOff(a, s, now); err != nil {
			return err
		}
		if err := r.checkKind(s); err != nil {
			return err
		}
		r.AutoplayHold = false
		it.IsAutoplay = false
		it.AddedBy = &Guest{GuestID: a.GuestID, Nickname: a.Nickname}
		it.AddedAt = now
		it.Seq = r.nextSeq()
		it.ByHost = a.IsHost
		if !slices.Contains(it.Voters, a.GuestID) {
			it.Voters = append(it.Voters, a.GuestID)
		}
		it.RemoveVoters = slices.DeleteFunc(it.RemoveVoters, func(v string) bool { return v == a.GuestID })
		r.SortQueue()
		return nil
	}
	if err := r.checkCanRequest(a); err != nil {
		return err
	}
	if err := r.checkVotedOff(a, s, now); err != nil {
		return err
	}
	if err := r.checkKind(s); err != nil {
		return err
	}
	r.AutoplayHold = false
	r.Queue = append(r.Queue, QueueItem{
		ID:      newID(),
		Song:    s,
		AddedBy: &Guest{GuestID: a.GuestID, Nickname: a.Nickname},
		Voters:  []string{a.GuestID},
		AddedAt: now,
		Seq:     r.nextSeq(),
		ByHost:  a.IsHost,
	})
	r.SortQueue()
	return nil
}

func (r *Room) checkKind(s Song) error {
	if r.RejectVideos && s.Kind == KindVideo {
		return ruleErr(CodeVideosDisabled, "the host turned off music videos; pick the song version")
	}
	return nil
}

// checkVotedOff: guests can't add a song the crowd voted off until the block ends (host and
// moderators can, as with the lock).
func (r *Room) checkVotedOff(a Actor, s Song, now time.Time) error {
	if !a.IsHost && !a.IsModerator && r.IsVotedOff(s.VideoID, now) {
		return ruleErr(CodeVotedOff, "the party voted that song off; try again later")
	}
	return nil
}

func (r *Room) checkCanRequest(a Actor) error {
	if a.IsHost || a.IsModerator {
		return nil
	}
	if r.Locked {
		return ruleErr(CodeQueueLocked, "the host locked the queue")
	}
	if r.SongLimit > 0 && r.PendingCount(a.GuestID) >= r.SongLimit {
		return ruleErr(CodeCapReached, fmt.Sprintf("the limit is %d waiting songs per person; wait until one of yours plays", r.SongLimit))
	}
	return nil
}

// SetSongLimit changes the per-guest limit of waiting songs (host action). 0 = unlimited.
// Lowering it never removes songs; it only blocks new adds until a guest is under the limit.
func (r *Room) SetSongLimit(limit int) error {
	if !slices.Contains(AllowedSongLimits, limit) {
		return ruleErr(CodeInvalidLimit, fmt.Sprintf("song limit must be one of %v (0 = unlimited)", AllowedSongLimits))
	}
	r.SongLimit = limit
	return nil
}

// PendingCount is how many real (non-autoplay) queued songs guestID added.
func (r *Room) PendingCount(guestID string) int {
	n := 0
	for _, it := range r.Queue {
		if !it.IsAutoplay && it.AddedBy != nil && it.AddedBy.GuestID == guestID {
			n++
		}
	}
	return n
}

// ToggleVote adds or removes guestID's vote on itemID and reports whether the vote is now on.
// Voting is allowed while the queue is locked (the lock only blocks adding songs).
func (r *Room) ToggleVote(guestID, itemID string) (bool, error) {
	i := r.indexByID(itemID)
	if i < 0 {
		return false, ruleErr(CodeItemNotFound, "that song is no longer in the queue")
	}
	it := &r.Queue[i]
	voted := false
	if j := slices.Index(it.Voters, guestID); j >= 0 {
		it.Voters = slices.Delete(it.Voters, j, j+1)
	} else {
		it.Voters = append(it.Voters, guestID)
		it.RemoveVoters = slices.DeleteFunc(it.RemoveVoters, func(v string) bool { return v == guestID })
		voted = true
	}
	r.SortQueue()
	return voted, nil
}

// RemoveItem deletes a queued song (host action).
func (r *Room) RemoveItem(itemID string) error {
	i := r.indexByID(itemID)
	if i < 0 {
		return ruleErr(CodeItemNotFound, "that song is no longer in the queue")
	}
	r.Queue = slices.Delete(r.Queue, i, i+1)
	return nil
}

// SortQueue lays out the queue. Unpinned songs are ordered by: votes desc, then the tier (real
// requests and imports before autoplay), the adder with the fewest songs played so far (fairness),
// oldest first, insertion order. So an upvoted autoplay song passes 0-vote requests. Songs the host pinned keep their slot no matter the votes; unpinned songs fill around them.
func (r *Room) SortQueue() {
	var pinned, free []QueueItem
	for _, it := range r.Queue {
		if it.Pinned {
			pinned = append(pinned, it)
		} else {
			free = append(free, it)
		}
	}
	sort.SliceStable(free, func(i, j int) bool { return r.voteLess(&free[i], &free[j]) })
	sort.SliceStable(pinned, func(i, j int) bool {
		if pinned[i].PinSlot != pinned[j].PinSlot {
			return pinned[i].PinSlot < pinned[j].PinSlot
		}
		return pinned[i].Seq < pinned[j].Seq
	})
	out := make([]QueueItem, 0, len(r.Queue))
	pi, fi := 0, 0
	for len(out) < len(r.Queue) {
		if pi < len(pinned) && (pinned[pi].PinSlot <= len(out) || fi >= len(free)) {
			pinned[pi].PinSlot = len(out) // normalize: a slot past the end becomes the real position
			out = append(out, pinned[pi])
			pi++
		} else {
			out = append(out, free[fi])
			fi++
		}
	}
	r.Queue = out
}

func (r *Room) voteLess(a, b *QueueItem) bool {
	if va, vb := len(a.Voters), len(b.Voters); va != vb {
		return va > vb
	}
	if a.IsAutoplay != b.IsAutoplay {
		return !a.IsAutoplay
	}
	if pa, pb := r.playedBy(a), r.playedBy(b); pa != pb {
		return pa < pb
	}
	if !a.AddedAt.Equal(b.AddedAt) {
		return a.AddedAt.Before(b.AddedAt)
	}
	if a.Seq != b.Seq {
		return a.Seq < b.Seq
	}
	return a.ID < b.ID
}

// MoveItem pins a song at queue position toIndex (host drag-and-drop). If another pinned song
// already holds that slot, it (and any pin it then collides with) moves down one.
func (r *Room) MoveItem(itemID string, toIndex int) error {
	i := r.indexByID(itemID)
	if i < 0 {
		return ruleErr(CodeItemNotFound, "that song is no longer in the queue")
	}
	to := max(0, min(toIndex, len(r.Queue)-1))
	r.Queue[i].Pinned = true
	r.Queue[i].PinSlot = to
	// Resolve collisions: other pins at or below the new slot, in slot order, get pushed down.
	var others []*QueueItem
	for k := range r.Queue {
		if k != i && r.Queue[k].Pinned && r.Queue[k].PinSlot >= to {
			others = append(others, &r.Queue[k])
		}
	}
	sort.SliceStable(others, func(a, b int) bool { return others[a].PinSlot < others[b].PinSlot })
	next := to + 1
	for _, o := range others {
		if o.PinSlot < next {
			o.PinSlot = next
		}
		next = o.PinSlot + 1
	}
	r.SortQueue()
	return nil
}

// UnpinItem returns a pinned song to vote order.
func (r *Room) UnpinItem(itemID string) error {
	i := r.indexByID(itemID)
	if i < 0 {
		return ruleErr(CodeItemNotFound, "that song is no longer in the queue")
	}
	r.Queue[i].Pinned = false
	r.Queue[i].PinSlot = 0
	r.SortQueue()
	return nil
}

func (r *Room) playedBy(it *QueueItem) int {
	if it.AddedBy == nil {
		return 0
	}
	return r.PlayedCounts[it.AddedBy.GuestID]
}

// Advance ends the current song and starts the next one, returning the song that ended (if any).
// A song that played (ended or skipped) becomes the radio seed. A failed song (embed error)
// doesn't: its adder's played count is refunded. Either way it goes into RecentlyPlayed so
// radio won't suggest it again.
func (r *Room) Advance(currentFailed bool) *QueueItem { return r.advanceTo(currentFailed, "") }

// PlayNow starts itemID right away (host "Play now"): the current song ends as if skipped and the
// chosen song leaves the queue wherever it was (requests, autoplay or pinned).
func (r *Room) PlayNow(itemID string) (*QueueItem, error) {
	if r.indexByID(itemID) < 0 {
		return nil, ruleErr(CodeItemNotFound, "that song is no longer in the queue")
	}
	return r.advanceTo(false, itemID), nil
}

// advanceTo ends the current song and starts the queue's first song, or itemID when given.
func (r *Room) advanceTo(currentFailed bool, itemID string) *QueueItem {
	prev := r.NowPlaying
	if prev != nil {
		if currentFailed {
			if prev.AddedBy != nil && !prev.IsAutoplay && r.PlayedCounts[prev.AddedBy.GuestID] > 0 {
				r.PlayedCounts[prev.AddedBy.GuestID]--
			}
		} else {
			r.LastPlayedVideoID = prev.Song.VideoID
			r.pushHistory(prev)
		}
		r.pushRecent(prev.Song.VideoID)
	}
	r.NowPlaying = nil
	r.Paused = false
	r.AutoplayHold = false // a new song starts: autoplay may top the queue up again
	if len(r.Queue) > 0 {
		r.SortQueue()
		idx := 0
		if itemID != "" {
			idx = max(0, r.indexByID(itemID))
		}
		next := r.Queue[idx]
		r.Queue = slices.Delete(r.Queue, idx, idx+1)
		next.Pinned, next.PinSlot = false, 0
		r.NowPlaying = &next
		// Pinned slots mean "N songs from now": everything moved up by one.
		for k := range r.Queue {
			if r.Queue[k].Pinned && r.Queue[k].PinSlot > 0 {
				r.Queue[k].PinSlot--
			}
		}
		r.SortQueue()
		if next.AddedBy != nil && !next.IsAutoplay {
			if r.PlayedCounts == nil {
				r.PlayedCounts = map[string]int{}
			}
			r.PlayedCounts[next.AddedBy.GuestID]++
		}
	}
	return prev
}

// pushHistory adds a song that played (ended or skipped) to the "Played" list. PositionAt is when
// it started (the timeline is reset to 0 when a song starts).
func (r *Room) pushHistory(it *QueueItem) {
	p := Played{ItemID: it.ID, Song: it.Song, IsAutoplay: it.IsAutoplay, ByHost: it.ByHost, Imported: it.Imported, PlayedAt: it.AddedAt}
	if !r.PositionAt.IsZero() {
		p.PlayedAt = r.PositionAt.Add(-time.Duration(r.PositionMs) * time.Millisecond)
	}
	if it.AddedBy != nil {
		g := *it.AddedBy
		p.AddedBy = &g
	}
	r.History = append(r.History, p)
	if over := len(r.History) - HistoryMax; over > 0 {
		r.History = slices.Clone(r.History[over:])
	}
}

// PlayedSong is a song from the "Played" list (the server's own metadata), for "Add again".
func (r *Room) PlayedSong(videoID string) (Song, bool) {
	for i := len(r.History) - 1; i >= 0; i-- {
		if r.History[i].Song.VideoID == videoID {
			return r.History[i].Song, true
		}
	}
	return Song{}, false
}

// PlaySong starts a song from the "Played" list right away (host): it becomes a Host pick, or the
// queued copy plays when it's already waiting. The current song ends as if skipped.
func (r *Room) PlaySong(a Actor, videoID string, now time.Time, newID func() string) error {
	s, ok := r.PlayedSong(videoID)
	if !ok {
		return ruleErr(CodeItemNotFound, "that song isn't in the Played list")
	}
	if r.NowPlaying != nil && r.NowPlaying.Song.VideoID == videoID {
		return ruleErr(CodeAlreadyPlaying, "that song is playing right now")
	}
	if r.indexByVideo(videoID) < 0 {
		if err := r.AddSong(a, s, now, newID); err != nil {
			return err
		}
	}
	i := r.indexByVideo(videoID)
	if i < 0 {
		return ruleErr(CodeItemNotFound, "that song is no longer in the queue")
	}
	_, err := r.PlayNow(r.Queue[i].ID)
	return err
}

func (r *Room) pushRecent(videoID string) {
	if i := slices.Index(r.RecentlyPlayed, videoID); i >= 0 {
		r.RecentlyPlayed = slices.Delete(r.RecentlyPlayed, i, i+1)
	}
	r.RecentlyPlayed = append(r.RecentlyPlayed, videoID)
	if over := len(r.RecentlyPlayed) - RecentlyPlayedMax; over > 0 {
		r.RecentlyPlayed = r.RecentlyPlayed[over:]
	}
}

// RadioSeed is the videoId to base autoplay radio on: the current song, else the last one played,
// else the top real request (so a fresh party fills its buffer as soon as someone adds a song).
func (r *Room) RadioSeed() string {
	if r.NowPlaying != nil {
		return r.NowPlaying.Song.VideoID
	}
	if r.LastPlayedVideoID != "" {
		return r.LastPlayedVideoID
	}
	for _, it := range r.Queue {
		if !it.IsAutoplay {
			return it.Song.VideoID
		}
	}
	return ""
}

// RadioSeeds lists songs autoplay radio can start from, best first: RadioSeed, then the most
// recently played ones, then requests. When one yields nothing new (e.g. a music video's radio is
// all videos while videos are off), autoplay tries the next instead of going silent.
func (r *Room) RadioSeeds(max int) []string {
	var out []string
	add := func(v string) {
		if v != "" && !slices.Contains(out, v) && len(out) < max {
			out = append(out, v)
		}
	}
	add(r.RadioSeed())
	for i := len(r.RecentlyPlayed) - 1; i >= 0; i-- {
		add(r.RecentlyPlayed[i])
	}
	for _, it := range r.Queue {
		if !it.IsAutoplay {
			add(it.Song.VideoID)
		}
	}
	return out
}

// AutoplayExclude is every song autoplay must not suggest now: queued, playing, recently played,
// disliked by the host, or voted off by the party.
func (r *Room) AutoplayExclude(now time.Time) []string {
	out := make([]string, 0, len(r.Queue)+len(r.RecentlyPlayed)+len(r.Disliked)+1)
	for _, it := range r.Queue {
		out = append(out, it.Song.VideoID)
	}
	if r.NowPlaying != nil {
		out = append(out, r.NowPlaying.Song.VideoID)
	}
	out = append(out, r.RecentlyPlayed...)
	out = append(out, r.votedOffIDs(now)...)
	return append(out, r.Disliked...)
}

// Autoplay styles (the host's "Autoplay" setting).
const (
	StyleFamiliar = "familiar"
	StyleDiscover = "discover"
	StyleDeepCuts = "deepcuts"
	StyleParty    = "party"
	StyleChill    = "chill"
)

// AutoplayStyles in menu order.
var AutoplayStyles = []string{StyleFamiliar, StyleDiscover, StyleDeepCuts, StyleParty, StyleChill}

// StyleNeedsAccount: styles built from the owner's YouTube Music account (likes, history, mixes).
// Party and Chill come from YouTube Music's public mood playlists and work without one.
func StyleNeedsAccount(style string) bool { return style != StyleParty && style != StyleChill }

// Style is the room's autoplay style ("" stored = familiar).
func (r *Room) Style() string {
	if r.AutoplayStyle == "" {
		return StyleFamiliar
	}
	return r.AutoplayStyle
}

// SetAutoplayStyle changes how autoplay picks songs. Queued autoplay songs nobody voted for and
// the host didn't pin are dropped, so the new style is heard right away. It returns how many were dropped.
func (r *Room) SetAutoplayStyle(style string) (int, error) {
	if !slices.Contains(AutoplayStyles, style) {
		return 0, ruleErr(CodeInvalidLimit, "unknown autoplay style")
	}
	if style == r.Style() {
		return 0, nil
	}
	r.AutoplayStyle = style
	return r.dropUnvotedAutoplay(func(QueueItem) bool { return true }), nil
}

func (r *Room) dropUnvotedAutoplay(match func(QueueItem) bool) int {
	kept := r.Queue[:0]
	dropped := 0
	for _, it := range r.Queue {
		if it.IsAutoplay && !it.Pinned && len(it.Voters) == 0 && match(it) {
			dropped++
			continue
		}
		kept = append(kept, it)
	}
	r.Queue = kept
	return dropped
}

// Dislike records the host's dislike: autoplay never picks the song again, and queued autoplay
// copies nobody voted for leave the queue. (Skipping it, if it's playing, is the caller's job.)
func (r *Room) Dislike(videoID string) {
	if !slices.Contains(r.Disliked, videoID) {
		r.Disliked = append(r.Disliked, videoID)
		if over := len(r.Disliked) - DislikedMax; over > 0 {
			r.Disliked = slices.Clone(r.Disliked[over:])
		}
	}
	r.dropUnvotedAutoplay(func(it QueueItem) bool { return it.Song.VideoID == videoID })
}

// Undislike takes a song off the dislike list (the host cleared the dislike).
func (r *Room) Undislike(videoID string) {
	if i := slices.Index(r.Disliked, videoID); i >= 0 {
		r.Disliked = slices.Delete(r.Disliked, i, i+1)
	}
}

// AddAutoplay queues up to max radio songs as autoplay items (0 votes, no adder), skipping
// invalid songs and anything queued, playing, or recently played. It returns how many were added.
func (r *Room) AddAutoplay(songs []Song, now time.Time, newID func() string, max int) int {
	added := 0
	for _, s := range songs {
		if added >= max {
			break
		}
		if ValidateSong(s) != nil || r.checkKind(s) != nil || r.indexByVideo(s.VideoID) >= 0 ||
			(r.NowPlaying != nil && r.NowPlaying.Song.VideoID == s.VideoID) ||
			slices.Contains(r.RecentlyPlayed, s.VideoID) || slices.Contains(r.Disliked, s.VideoID) ||
			r.IsVotedOff(s.VideoID, now) {
			continue
		}
		r.Queue = append(r.Queue, QueueItem{
			ID:         newID(),
			Song:       s,
			Voters:     []string{},
			IsAutoplay: true,
			AddedAt:    now,
			Seq:        r.nextSeq(), // keeps radio order
		})
		added++
	}
	r.SortQueue()
	return added
}

// Ban blocks a guest by public ID, removes their pending songs and every vote they cast, and
// takes away any moderator role. The currently playing song is left alone (the host can skip it).
func (r *Room) Ban(publicID string) {
	if !slices.Contains(r.BannedGuests, publicID) {
		r.BannedGuests = append(r.BannedGuests, publicID)
	}
	r.Moderators = slices.DeleteFunc(r.Moderators, func(p string) bool { return p == publicID })
	isBanned := func(guestID string) bool { return PublicID(r.RoomCode, guestID) == publicID }
	r.Queue = slices.DeleteFunc(r.Queue, func(it QueueItem) bool {
		return !it.IsAutoplay && it.AddedBy != nil && isBanned(it.AddedBy.GuestID)
	})
	for i := range r.Queue {
		r.Queue[i].Voters = slices.DeleteFunc(r.Queue[i].Voters, isBanned)
		r.Queue[i].RemoveVoters = slices.DeleteFunc(r.Queue[i].RemoveVoters, isBanned)
	}
	r.SortQueue()
}

// IsBanned reports whether guestID is banned from this room.
func (r *Room) IsBanned(guestID string) bool {
	return slices.Contains(r.BannedGuests, PublicID(r.RoomCode, guestID))
}

// Touch records activity, extending the room's expiry.
func (r *Room) Touch(now time.Time, ttl time.Duration) {
	r.UpdatedAt = now
	r.ExpiresAt = now.Add(ttl)
}

func (r *Room) nextSeq() int64 {
	r.NextSeq++
	return r.NextSeq
}

func (r *Room) indexByVideo(videoID string) int {
	return slices.IndexFunc(r.Queue, func(it QueueItem) bool { return it.Song.VideoID == videoID })
}

func (r *Room) indexByID(itemID string) int {
	return slices.IndexFunc(r.Queue, func(it QueueItem) bool { return it.ID == itemID })
}

// Position is NowPlaying's playback position at `now` (frozen while paused).
func (r *Room) Position(now time.Time) int64 {
	if r.NowPlaying == nil {
		return 0
	}
	if r.Paused || r.PositionAt.IsZero() {
		return r.PositionMs
	}
	return r.PositionMs + now.Sub(r.PositionAt).Milliseconds()
}

// SetPosition anchors the timeline: position `ms` at `now`, playing or paused.
func (r *Room) SetPosition(ms int64, now time.Time, paused bool) {
	if ms < 0 {
		ms = 0
	}
	r.PositionMs, r.PositionAt, r.Paused = ms, now, paused
}

// IsModerator reports whether the guest with this public ID was promoted by the host.
func (r *Room) IsModerator(publicID string) bool {
	return publicID != "" && slices.Contains(r.Moderators, publicID)
}

// SetModerator grants or revokes the moderator role (host action). The host can't be a moderator.
func (r *Room) SetModerator(publicID string, on bool) error {
	if publicID == "" || publicID == r.HostPublicID {
		return ruleErr(CodeInvalidLimit, "invalid guest")
	}
	if on && !slices.Contains(r.Moderators, publicID) {
		r.Moderators = append(r.Moderators, publicID)
	}
	if !on {
		r.Moderators = slices.DeleteFunc(r.Moderators, func(p string) bool { return p == publicID })
	}
	return nil
}

// ClearQueue empties every upcoming song (host action). Autoplay holds until the next song starts
// or someone requests a song; otherwise it would refill the queue right away.
func (r *Room) ClearQueue() {
	r.Queue = []QueueItem{}
	// Hold autoplay only while a song is playing (so the cleared queue doesn't refill instantly);
	// with nothing playing a hold would just mean silence.
	r.AutoplayHold = r.NowPlaying != nil
}

// AddImported appends playlist tracks as requests by `a` (host), in playlist order, up to `max`.
// Duplicates (queued or playing), invalid songs and videos while they're turned off are skipped.
func (r *Room) AddImported(songs []Song, a Actor, now time.Time, newID func() string, max int) (added, skipped int) {
	for _, s := range songs {
		playing := r.NowPlaying != nil && r.NowPlaying.Song.VideoID == s.VideoID
		if added >= max || ValidateSong(s) != nil || r.checkKind(s) != nil || r.indexByVideo(s.VideoID) >= 0 || playing {
			skipped++
			continue
		}
		r.Queue = append(r.Queue, QueueItem{
			ID:       newID(),
			Song:     s,
			AddedBy:  &Guest{GuestID: a.GuestID, Nickname: a.Nickname},
			Voters:   []string{}, // imports start at 0 votes, so they don't crowd out requests
			AddedAt:  now,
			Seq:      r.nextSeq(),
			ByHost:   a.IsHost,
			Imported: true,
		})
		added++
	}
	if added > 0 {
		r.AutoplayHold = false
		r.SortQueue()
	}
	return added, skipped
}
