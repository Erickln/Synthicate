package room

import (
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

const (
	MaxPendingPerGuest = 3
	RecentlyPlayedMax  = 50
	MaxSongSeconds     = 600
	maxSongText        = 200
)

// Rule error codes, shared with the WebSocket protocol.
const (
	CodeQueueLocked    = "queue_locked"
	CodeCapReached     = "cap_reached"
	CodeAlreadyPlaying = "already_playing"
	CodeAlreadyVoted   = "already_voted"
	CodeItemNotFound   = "item_not_found"
	CodeInvalidSong    = "invalid_song"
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
	GuestID  string
	Nickname string
	IsHost   bool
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
	}
	return nil
}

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
//   - queued as autoplay  -> promoted to a real request by this guest (cap/lock apply)
//   - new                 -> added with the adder's vote (cap/lock apply)
//
// The host is exempt from the cap and the lock.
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
			r.SortQueue()
			return nil
		}
		if err := r.checkCanRequest(a); err != nil {
			return err
		}
		it.IsAutoplay = false
		it.AddedBy = &Guest{GuestID: a.GuestID, Nickname: a.Nickname}
		it.AddedAt = now
		it.Seq = r.nextSeq()
		if !slices.Contains(it.Voters, a.GuestID) {
			it.Voters = append(it.Voters, a.GuestID)
		}
		r.SortQueue()
		return nil
	}
	if err := r.checkCanRequest(a); err != nil {
		return err
	}
	r.Queue = append(r.Queue, QueueItem{
		ID:      newID(),
		Song:    s,
		AddedBy: &Guest{GuestID: a.GuestID, Nickname: a.Nickname},
		Voters:  []string{a.GuestID},
		AddedAt: now,
		Seq:     r.nextSeq(),
	})
	r.SortQueue()
	return nil
}

func (r *Room) checkCanRequest(a Actor) error {
	if a.IsHost {
		return nil
	}
	if r.Locked {
		return ruleErr(CodeQueueLocked, "the host locked the queue")
	}
	if r.PendingCount(a.GuestID) >= MaxPendingPerGuest {
		return ruleErr(CodeCapReached, "you already have 3 songs waiting; wait until one plays")
	}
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

// SortQueue orders the queue: real requests before autoplay, then votes desc, then the adder
// with the fewest songs played so far (fairness), then oldest first, then ID for determinism.
func (r *Room) SortQueue() {
	sort.SliceStable(r.Queue, func(i, j int) bool {
		a, b := &r.Queue[i], &r.Queue[j]
		if a.IsAutoplay != b.IsAutoplay {
			return !a.IsAutoplay
		}
		if va, vb := len(a.Voters), len(b.Voters); va != vb {
			return va > vb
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
	})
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
func (r *Room) Advance(currentFailed bool) *QueueItem {
	prev := r.NowPlaying
	if prev != nil {
		if currentFailed {
			if prev.AddedBy != nil && !prev.IsAutoplay && r.PlayedCounts[prev.AddedBy.GuestID] > 0 {
				r.PlayedCounts[prev.AddedBy.GuestID]--
			}
		} else {
			r.LastPlayedVideoID = prev.Song.VideoID
		}
		r.pushRecent(prev.Song.VideoID)
	}
	r.NowPlaying = nil
	r.Paused = false
	if len(r.Queue) > 0 {
		r.SortQueue()
		next := r.Queue[0]
		r.Queue = slices.Delete(r.Queue, 0, 1)
		r.NowPlaying = &next
		if next.AddedBy != nil && !next.IsAutoplay {
			if r.PlayedCounts == nil {
				r.PlayedCounts = map[string]int{}
			}
			r.PlayedCounts[next.AddedBy.GuestID]++
		}
	}
	return prev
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

// RadioSeed is the videoId to base autoplay radio on: the current song, else the last one played.
func (r *Room) RadioSeed() string {
	if r.NowPlaying != nil {
		return r.NowPlaying.Song.VideoID
	}
	return r.LastPlayedVideoID
}

// AddAutoplay queues up to max radio songs as autoplay items (0 votes, no adder), skipping
// invalid songs and anything queued, playing, or recently played. It returns how many were added.
func (r *Room) AddAutoplay(songs []Song, now time.Time, newID func() string, max int) int {
	added := 0
	for _, s := range songs {
		if added >= max {
			break
		}
		if ValidateSong(s) != nil || r.indexByVideo(s.VideoID) >= 0 ||
			(r.NowPlaying != nil && r.NowPlaying.Song.VideoID == s.VideoID) ||
			slices.Contains(r.RecentlyPlayed, s.VideoID) {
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

// Ban blocks a guest by public ID, removes their pending songs and every vote they cast.
// The currently playing song is left alone (the host can skip it).
func (r *Room) Ban(publicID string) {
	if !slices.Contains(r.BannedGuests, publicID) {
		r.BannedGuests = append(r.BannedGuests, publicID)
	}
	isBanned := func(guestID string) bool { return PublicID(r.RoomCode, guestID) == publicID }
	r.Queue = slices.DeleteFunc(r.Queue, func(it QueueItem) bool {
		return !it.IsAutoplay && it.AddedBy != nil && isBanned(it.AddedBy.GuestID)
	})
	for i := range r.Queue {
		r.Queue[i].Voters = slices.DeleteFunc(r.Queue[i].Voters, isBanned)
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
