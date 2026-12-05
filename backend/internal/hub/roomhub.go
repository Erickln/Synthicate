package hub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"github.com/Erickln/Synthicate/backend/internal/room"
)

// Actor commands.
type (
	cmdJoin struct {
		c         *Client
		hostToken string
		reqID     string
		reply     chan *joinError
	}
	cmdLeave   struct{ c *Client }
	cmdMessage struct {
		c   *Client
		env Envelope
	}
	cmdNotify struct {
		c   *Client
		msg []byte
	}
	cmdRadio struct {
		seed   string
		songs  []room.Song
		err    error
		forYou bool // from the account's picks (ForYou), not the seed's radio
	}
	cmdStop struct{}
	cmdLike struct {
		videoID   string
		rating    string // like | dislike | none
		available bool
		expired   bool
		err       error // a failed like/unlike (reported to the host)
		reqID     string
	}
	cmdImport struct {
		c     *Client
		reqID string
		mix   bool
		title string
		songs []room.Song
		total int
		err   error
	}
)

// RoomHub is the actor that owns one room's state. Only its run goroutine touches `room`,
// `clients` and the timers, so none of them need locks.
type RoomHub struct {
	h    *Hub
	code string
	log  *slog.Logger

	room    *room.Room
	clients map[*Client]struct{}
	host    *Client

	hostAnnounced bool // what guests were last told about the host
	graceTimer    *time.Timer
	voteOffTimer  *time.Timer // after a leave: recheck vote-offs once VoteOffLeaveGrace passed
	voteOffC      <-chan time.Time
	graceC        <-chan time.Time
	idleTimer     *time.Timer
	idleC         <-chan time.Time

	importing     bool
	refilling     bool
	refillRetryAt time.Time
	// Radio seeds that added nothing new since the main seed (the current song) last changed.
	exhausted    map[string]bool
	exhaustedFor string
	// forYouSkip: ForYou added nothing new (or failed) for this seed (skipKey): use radio for it.
	forYouSkip  string
	likeFor     string // video whose like state was last sent to the host tab
	historySent string // which Played list clients last got (see broadcastHistory)
	listened    string // queue item already sent to the account's watch history (see maybeListened)
	// lastSeen: when each person (public ID) last left, so a refresh or reconnect isn't announced
	// to the host as a new arrival. Entries older than JoinQuietPeriod are pruned on every join.
	lastSeen map[string]time.Time

	persist *persister
	cmds    chan any
	done    chan struct{}
	ctx     context.Context // canceled when the actor stops (aborts in-flight radio calls)
	cancel  context.CancelFunc
}

func newRoomHub(h *Hub, rm *room.Room) *RoomHub {
	ctx, cancel := context.WithCancel(context.Background())
	return &RoomHub{
		h:       h,
		code:    rm.RoomCode,
		log:     h.log.With("room", rm.RoomCode),
		room:    rm,
		clients: map[*Client]struct{}{},
		persist: newPersister(h.store, h.log.With("room", rm.RoomCode)),
		cmds:    make(chan any, 256),
		done:    make(chan struct{}),
		ctx:     ctx,
		cancel:  cancel,
	}
}

// post delivers a command unless the actor has stopped.
func (rh *RoomHub) post(cmd any) {
	select {
	case rh.cmds <- cmd:
	case <-rh.done:
	}
}

func (rh *RoomHub) run() {
	defer rh.h.wg.Done()
	go rh.persist.run()
	expiry := time.NewTicker(rh.h.opts.ExpiryCheck)
	defer expiry.Stop()
	rh.startIdle()

	for {
		select {
		case cmd := <-rh.cmds:
			if stop := rh.handle(cmd); stop {
				return
			}
		case <-rh.graceC:
			rh.graceC = nil
			if rh.host == nil && rh.hostAnnounced {
				rh.hostAnnounced = false
				rh.broadcast(encode(TypeHostStatus, HostStatusPayload{Connected: false}))
			}
		case <-rh.voteOffC:
			rh.voteOffTimer, rh.voteOffC = nil, nil
			rh.recheckVoteOffs()
		case <-rh.idleC:
			rh.idleC = nil
			if len(rh.clients) == 0 {
				rh.log.Info("room unloaded (idle)")
				rh.stop(0, "")
				return
			}
		case <-expiry.C:
			if !rh.h.opts.Now().Before(rh.room.ExpiresAt) {
				rh.log.Info("room expired")
				rh.closeRoom(ReasonExpired)
				return
			}
		case <-rh.persist.gone:
			rh.log.Info("room document gone (TTL expired)")
			rh.closeRoom(ReasonExpired)
			return
		}
	}
}

// handle applies one command and reports whether the actor must exit.
func (rh *RoomHub) handle(cmd any) bool {
	switch c := cmd.(type) {
	case cmdJoin:
		rh.handleJoin(c)
	case cmdLeave:
		if _, ok := rh.clients[c.c]; ok {
			rh.dropClient(c.c, nil, websocket.CloseNormalClosure, "")
			rh.scheduleVoteOffCheck()
		}
	case cmdNotify:
		if _, ok := rh.clients[c.c]; ok {
			rh.sendTo(c.c, c.msg)
		}
	case cmdMessage:
		if _, ok := rh.clients[c.c]; !ok {
			return false // replaced/kicked connection still draining
		}
		if stop := rh.handleMessage(c.c, c.env); stop {
			return true
		}
	case cmdRadio:
		rh.handleRadio(c)
	case cmdImport:
		rh.handleImport(c)
	case cmdLike:
		rh.handleLike(c)
	case cmdPresence:
		c.reply <- presenceOf(rh.room, rh.h.opts.Now())
	case cmdRotateToken:
		rh.room.HostTokenHash = c.hash
		rh.persistNow()
		c.reply <- struct{}{}
	case cmdStop:
		rh.stop(websocket.CloseGoingAway, "server restarting")
		return true
	}
	rh.maybeRefill()
	return false
}

func (rh *RoomHub) handleJoin(j cmdJoin) {
	r, c := rh.room, j.c
	isHost := j.hostToken != ""
	switch {
	case isHost && !room.VerifyToken(j.hostToken, r.HostTokenHash):
		j.reply <- &joinError{CodeInvalidHostToken, "host token is not valid for this room", CloseInvalidHostToken}
		return
	case !isHost && r.IsBanned(c.guestID):
		j.reply <- &joinError{CodeBanned, "you were removed from this room by the host", CloseBanned}
		return
	case !isHost && len(rh.clients) >= rh.h.opts.MaxClients:
		j.reply <- &joinError{CodeRoomFull, "this room is full", CloseRoomFull}
		return
	}
	c.isHost = isHost
	c.publicID = room.PublicID(rh.code, c.guestID)
	// The secret co-host nickname: full host powers, shown as "Host" so the name is never broadcast.
	if secret := rh.h.opts.CohostNickname; !isHost && secret != "" && strings.EqualFold(strings.TrimSpace(c.nickname), secret) {
		c.cohost = true
		c.nickname = CohostDisplayName
	} else if !isHost && reservedNickname(c.nickname) {
		c.nickname = "Guest" // nobody else may look like the host
	}

	if isHost {
		r.HostPublicID = c.publicID
		if old := rh.host; old != nil {
			rh.log.Info("host connection replaced")
			rh.dropClient(old, errorMsg(CodeHostReplaced, "the host opened the room in another tab", ""), CloseHostReplaced, CodeHostReplaced)
		}
		rh.host = c
		rh.stopGrace()
		rh.likeFor = "" // tell the new host tab the like state of the current song
	}
	rh.clients[c] = struct{}{}
	rh.stopIdle()
	r.Touch(rh.h.opts.Now(), rh.h.opts.RoomTTL)
	rh.persistNow()
	j.reply <- nil

	role := rh.roleOf(c)
	rh.sendTo(c, encode(TypeJoined, JoinedPayload{Role: role, PublicID: c.publicID, Code: rh.code}))
	rh.sendTo(c, rh.queueMsg(c))
	rh.sendTo(c, rh.nowPlayingMsg(c))
	rh.sendTo(c, rh.historyMsg())
	if isHost && !rh.hostAnnounced {
		rh.hostAnnounced = true
		rh.broadcast(encode(TypeHostStatus, HostStatusPayload{Connected: true}))
	} else {
		rh.sendTo(c, encode(TypeHostStatus, HostStatusPayload{Connected: rh.hostAnnounced}))
	}
	rh.broadcastRoster()
	if r.HasRemoveVotes() {
		rh.broadcastQueue() // one more person: every "n/needed" changes
	}
	rh.announceArrival(c, role)
	rh.log.Info("client joined", "role", role, "publicId", c.publicID, "clients", len(rh.clients))
}

// JoinQuietPeriod: someone who left less than this long ago isn't announced again when they come
// back (a refresh, a dropped connection, switching apps on a phone).
const JoinQuietPeriod = 2 * time.Minute

// announceArrival tells the host's own tab (and nobody else) that someone new entered the party.
func (rh *RoomHub) announceArrival(c *Client, role string) {
	now := rh.h.opts.Now()
	for id, at := range rh.lastSeen {
		if now.Sub(at) > JoinQuietPeriod {
			delete(rh.lastSeen, id)
		}
	}
	if c.isHost || rh.host == nil || c.publicID == rh.room.HostPublicID {
		return
	}
	if _, recent := rh.lastSeen[c.publicID]; recent {
		return
	}
	for other := range rh.clients {
		if other != c && other.publicID == c.publicID {
			return // another tab of someone already here
		}
	}
	rh.sendTo(rh.host, encode(TypePersonJoined, PersonJoinedPayload{Nickname: c.nickname, Role: role}))
}

// roleOf: host connection > promoted moderator > guest.
func (rh *RoomHub) roleOf(c *Client) string {
	switch {
	case c.isHost:
		return RoleHost
	case c.cohost:
		return RoleCohost
	case rh.room.IsModerator(c.publicID):
		return RoleModerator
	default:
		return RoleGuest
	}
}

// broadcastRoster sends everyone the people currently connected: one entry per person (tabs merged).
func (rh *RoomHub) broadcastRoster() {
	byID := map[string]*RosterUser{}
	rank := map[string]int{RoleHost: 0, RoleCohost: 1, RoleModerator: 2, RoleGuest: 3}
	for c := range rh.clients {
		u, ok := byID[c.publicID]
		if !ok {
			u = &RosterUser{PublicID: c.publicID, Role: RoleGuest}
			byID[c.publicID] = u
		}
		if role := rh.roleOf(c); rank[role] < rank[u.Role] {
			u.Role = role
		}
		if c.nickname != "" && (u.Nickname == "" || !c.isHost) {
			u.Nickname = c.nickname
		}
	}
	users := make([]RosterUser, 0, len(byID))
	for _, u := range byID {
		users = append(users, *u)
	}
	sort.Slice(users, func(i, j int) bool {
		if rank[users[i].Role] != rank[users[j].Role] {
			return rank[users[i].Role] < rank[users[j].Role]
		}
		if a, b := strings.ToLower(users[i].Nickname), strings.ToLower(users[j].Nickname); a != b {
			return a < b
		}
		return users[i].PublicID < users[j].PublicID
	})
	rh.broadcast(encode(TypeRoster, RosterPayload{Users: users}))
}

// sendRole tells every connection of a person their (new) role.
func (rh *RoomHub) sendRole(publicID string) {
	for c := range rh.clients {
		if c.publicID == publicID {
			rh.sendTo(c, encode(TypeRoleUpdated, RolePayload{Role: rh.roleOf(c)}))
		}
	}
}

// handleMessage applies one client message. It returns true if the room was closed.
func (rh *RoomHub) handleMessage(c *Client, env Envelope) bool {
	r := rh.room
	opts := rh.h.opts
	now := opts.Now()
	hostPowers := c.isHost || c.cohost
	isMod := !hostPowers && r.IsModerator(c.publicID)
	actor := room.Actor{GuestID: c.guestID, Nickname: c.nickname, IsHost: hostPowers, IsModerator: isMod}
	fail := func(code, msg string) { rh.sendTo(c, errorMsg(code, msg, env.RequestID)) }
	failErr := func(err error) {
		var re *room.RuleError
		if errors.As(err, &re) {
			fail(re.Code, re.Message)
			return
		}
		fail(CodeInternal, "something went wrong")
	}
	decode := func(v any) bool {
		if len(env.Payload) == 0 || string(env.Payload) == "null" || json.Unmarshal(env.Payload, v) != nil {
			fail(CodeInvalidMessage, "invalid payload for "+env.Type)
			return false
		}
		return true
	}
	if playerTypes[env.Type] && !c.isHost {
		fail(CodeNotHost, "only the host's player can do that")
		return false
	}
	if (hostOnlyTypes[env.Type] || moderatorTypes[env.Type]) && !hostPowers {
		switch {
		case !isMod:
			fail(CodeNotHost, "only the host can do that")
			return false
		case hostOnlyTypes[env.Type]:
			fail(CodeNotAllowed, "only the host can do that (moderators can't)")
			return false
		}
	}

	var queueChanged, nowChanged bool
	switch env.Type {
	case TypeJoinRoom:
		fail(CodeAlreadyJoined, "already joined")

	case TypeAddSong:
		var p AddSongPayload
		if !decode(&p) {
			return false
		}
		if opts.Catalog != nil {
			// Only YouTube Music catalog songs, with the server's own metadata (not the client's).
			s, ok := opts.Catalog.Lookup(p.Song.VideoID)
			if !ok {
				s, ok = r.PlayedSong(p.Song.VideoID) // "Add again" from the Played list
			}
			if !ok {
				fail(room.CodeInvalidSong, "pick a song from the search")
				return false
			}
			p.Song = s
		}
		if err := r.AddSong(actor, p.Song, now, opts.NewID); err != nil {
			failErr(err)
			return false
		}
		queueChanged = true

	case TypeToggleVote:
		var p ItemPayload
		if !decode(&p) {
			return false
		}
		if _, err := r.ToggleVote(c.guestID, p.ItemID); err != nil {
			failErr(err)
			return false
		}
		queueChanged = true

	case TypeRemoveOwn:
		var p ItemPayload
		if !decode(&p) {
			return false
		}
		if err := r.RemoveOwn(c.guestID, p.ItemID); err != nil {
			failErr(err)
			return false
		}
		queueChanged = true

	case TypeToggleVoteOff:
		var p ItemPayload
		if !decode(&p) {
			return false
		}
		gone, err := r.ToggleRemoveVote(c.guestID, p.ItemID, rh.presentIDs(), now)
		if err != nil {
			failErr(err)
			return false
		}
		if gone != nil {
			rh.notifyVotedOff(*gone)
		}
		queueChanged = true

	case TypeHostPopNext, TypeHostSkip:
		var p CurrentItemPayload
		if !decode(&p) {
			return false
		}
		if !rh.isCurrent(p.CurrentItemID) {
			// Stale or duplicate (e.g. a second ENDED event): don't skip anything, just resync.
			rh.sendTo(c, rh.nowPlayingMsg(c))
			return false
		}
		rh.advance(false)
		queueChanged, nowChanged = true, true

	case TypeHostPlayNow:
		var p ItemPayload
		if !decode(&p) {
			return false
		}
		if _, err := r.PlayNow(p.ItemID); err != nil {
			failErr(err)
			return false
		}
		r.SetPosition(0, now, false)
		queueChanged, nowChanged = true, true

	case TypeHostPlaySong:
		var p PlaySongPayload
		if !decode(&p) {
			return false
		}
		if err := r.PlaySong(actor, p.VideoID, now, opts.NewID); err != nil {
			failErr(err)
			return false
		}
		r.SetPosition(0, now, false)
		queueChanged, nowChanged = true, true

	case TypeSongError:
		var p SongErrorPayload
		if !decode(&p) {
			return false
		}
		if r.NowPlaying == nil || r.NowPlaying.ID != p.ItemID {
			rh.sendTo(c, rh.nowPlayingMsg(c))
			return false
		}
		failed := rh.advance(true)
		rh.log.Info("song unplayable", "videoId", failed.Song.VideoID, "errorCode", p.ErrorCode)
		if failed.AddedBy != nil {
			msg := errorMsg(CodeSongUnplayable, fmt.Sprintf("%q can't be played here (the owner blocks embedding), so it was skipped", failed.Song.Title), "")
			for cl := range rh.clients {
				if cl.guestID == failed.AddedBy.GuestID {
					rh.sendTo(cl, msg)
				}
			}
		}
		queueChanged, nowChanged = true, true

	case TypeHostRemoveSong:
		var p ItemPayload
		if !decode(&p) {
			return false
		}
		if err := r.RemoveItem(p.ItemID); err != nil {
			failErr(err)
			return false
		}
		queueChanged = true

	case TypeHostPause, TypeHostResume:
		paused := env.Type == TypeHostPause
		if r.Paused == paused {
			return false
		}
		r.SetPosition(r.Position(now), now, paused)
		nowChanged = true

	case TypeHostPlayback:
		var p PlaybackPayload
		if !decode(&p) {
			return false
		}
		if r.NowPlaying == nil || r.NowPlaying.ID != p.ItemID || (p.State != "playing" && p.State != "paused") {
			rh.sendTo(c, rh.nowPlayingMsg(c)) // stale report: resync the host
			return false
		}
		paused := p.State == "paused"
		drift := r.Position(now) - p.PositionMs
		changed := paused != r.Paused || drift > TimelineTolerance.Milliseconds() || -drift > TimelineTolerance.Milliseconds()
		r.SetPosition(p.PositionMs, now, paused)
		rh.maybeListened(p.PositionMs)
		if !changed {
			return false // heartbeat matches the prediction: nothing to tell guests
		}
		nowChanged = true

	case TypeHostBanGuest:
		var p BanPayload
		if !decode(&p) {
			return false
		}
		if p.PublicID == "" || p.PublicID == c.publicID || p.PublicID == r.HostPublicID {
			fail(CodeInvalidMessage, "invalid guest to ban")
			return false
		}
		if isMod && (r.IsModerator(p.PublicID) || rh.isCohost(p.PublicID)) {
			fail(CodeNotAllowed, "moderators can't ban the host or other moderators")
			return false
		}
		r.Ban(p.PublicID)
		for cl := range rh.clients {
			if cl.publicID == p.PublicID && !cl.isHost {
				rh.dropClient(cl, errorMsg(CodeBanned, "you were removed from this room by the host", ""), CloseBanned, CodeBanned)
			}
		}
		rh.log.Info("guest banned", "publicId", p.PublicID, "by", rh.roleOf(c))
		rh.broadcastRoster()
		for _, it := range r.ApplyVoteOffs(rh.presentIDs(), now) {
			rh.notifyVotedOff(it)
		}
		queueChanged = true

	case TypeHostRestart:
		var p CurrentItemPayload
		if !decode(&p) {
			return false
		}
		if r.NowPlaying == nil || !rh.isCurrent(p.CurrentItemID) {
			rh.sendTo(c, rh.nowPlayingMsg(c))
			return false
		}
		r.SetPosition(0, now, r.Paused)
		nowChanged = true

	case TypeHostClearQueue:
		r.ClearQueue()
		queueChanged = true

	case TypeHostVideos:
		var p VideosPayload
		if !decode(&p) {
			return false
		}
		if r.RejectVideos == !p.Accept {
			return false
		}
		r.RejectVideos = !p.Accept
		queueChanged = true

	case TypeHostSetMod:
		var p SetModPayload
		if !decode(&p) {
			return false
		}
		if rh.isCohost(p.PublicID) {
			fail(CodeInvalidMessage, "the co-host already has host powers")
			return false
		}
		if err := r.SetModerator(p.PublicID, p.Moderator); err != nil {
			failErr(err)
			return false
		}
		rh.log.Info("moderator role changed", "publicId", p.PublicID, "moderator", p.Moderator)
		rh.persistNow()
		rh.sendRole(p.PublicID)
		rh.broadcastRoster()
		return false

	case TypeHostLike, TypeHostRate:
		vid, rating := "", ""
		if env.Type == TypeHostLike { // the older form: like on/off
			var p LikePayload
			if !decode(&p) {
				return false
			}
			vid, rating = p.VideoID, RatingNone
			if p.Like {
				rating = RatingLike
			}
		} else {
			var p RatePayload
			if !decode(&p) {
				return false
			}
			vid, rating = p.VideoID, p.Rating
		}
		acct := opts.Account
		if acct == nil || !videoIDRe.MatchString(vid) || (rating != RatingLike && rating != RatingDislike && rating != RatingNone) {
			fail(CodeInvalidMessage, "can't rate that song")
			return false
		}
		// A dislike acts right away, whatever YouTube answers: the song leaves (skipped if it's
		// playing) and autoplay never brings it back this party.
		if rating == RatingDislike {
			r.Dislike(vid)
			queueChanged = true
			if r.NowPlaying != nil && r.NowPlaying.Song.VideoID == vid {
				rh.advance(false)
				nowChanged = true
			}
		} else if slices.Contains(r.Disliked, vid) {
			r.Undislike(vid)
			rh.persistNow()
		}
		ctx, reqID := rh.ctx, env.RequestID
		go func() {
			ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
			defer cancel()
			err := acct.Rate(ctx, vid, rating)
			rh.post(cmdLike{videoID: vid, rating: rating, available: true, err: err, reqID: reqID})
		}()

	case TypeHostStyle:
		var p StylePayload
		if !decode(&p) {
			return false
		}
		if _, err := r.SetAutoplayStyle(p.Style); err != nil {
			failErr(err)
			return false
		}
		// Refill with the new style right away (dropped songs left room in the queue).
		rh.forYouSkip, rh.exhausted, rh.refillRetryAt = "", nil, time.Time{}
		rh.log.Info("autoplay style", "style", r.Style())
		queueChanged = true

	case TypeHostAudio:
		var p HostAudioPayload
		if !decode(&p) {
			return false
		}
		if r.HostAudioOnly != p.On {
			r.HostAudioOnly = p.On
			queueChanged = true
		}

	case TypeHostImport:
		var p ImportPayload
		if !decode(&p) {
			return false
		}
		kind, id, ok := ParseImportTarget(p.URL)
		if !ok {
			fail(CodeInvalidPlaylist, "paste a YouTube Music playlist or song link")
			return false
		}
		if rh.importing {
			fail(CodeImportFailed, "an import is already running")
			return false
		}
		if opts.Importer == nil {
			fail(CodeImportFailed, "playlist import isn't available")
			return false
		}
		rh.startImport(c, env.RequestID, kind, id)
		return false

	case TypeHostLockQueue:
		var p LockPayload
		if !decode(&p) {
			return false
		}
		if r.Locked == p.Locked {
			return false
		}
		r.Locked = p.Locked
		queueChanged = true

	case TypeHostMoveSong:
		var p MovePayload
		if !decode(&p) {
			return false
		}
		if err := r.MoveItem(p.ItemID, p.ToIndex); err != nil {
			failErr(err)
			return false
		}
		queueChanged = true

	case TypeHostUnpinSong:
		var p ItemPayload
		if !decode(&p) {
			return false
		}
		if err := r.UnpinItem(p.ItemID); err != nil {
			failErr(err)
			return false
		}
		queueChanged = true

	case TypeHostSongLimit:
		var p SongLimitPayload
		if !decode(&p) {
			return false
		}
		if r.SongLimit == p.Limit {
			return false
		}
		if err := r.SetSongLimit(p.Limit); err != nil {
			failErr(err)
			return false
		}
		rh.log.Info("song limit changed", "limit", p.Limit)
		queueChanged = true

	case TypeHostCloseRoom:
		rh.log.Info("room closed by host")
		rh.closeRoom(ReasonClosedByHost)
		return true

	default:
		fail(CodeInvalidMessage, "unknown message type "+env.Type)
		return false
	}

	if queueChanged || nowChanged {
		r.Touch(now, opts.RoomTTL)
		rh.persistNow()
	}
	if queueChanged {
		rh.broadcastQueue()
	}
	if nowChanged {
		rh.broadcastNowPlaying()
	}
	return false
}

func (rh *RoomHub) isCurrent(itemID string) bool {
	if rh.room.NowPlaying == nil {
		return itemID == ""
	}
	return rh.room.NowPlaying.ID == itemID
}

// maybeRefill tops the queue up to AutoplayTarget songs with autoplay radio (one fetch at a time).
func (rh *RoomHub) maybeRefill() {
	r := rh.room
	if r.AutoplayHold && r.NowPlaying == nil {
		// A hold with nothing playing would never end (no next song can start): release it. This
		// also repairs rooms saved in that state, e.g. after a restart.
		r.AutoplayHold = false
		rh.persistNow()
	}
	if (rh.h.radio == nil && rh.h.opts.ForYou == nil) || rh.refilling || r.AutoplayHold || len(r.Queue) >= rh.h.opts.AutoplayTarget {
		return
	}
	seed := r.RadioSeed()
	now := rh.h.opts.Now()
	if now.Before(rh.refillRetryAt) {
		return
	}
	// With a YouTube Music account connected, autoplay follows the account's taste (its mixes and
	// likes) instead of the current song's radio, so one guest's request doesn't steer the party.
	// It needs no seed song, so a brand-new party fills its queue (and starts playing) right away.
	allowVideos := !r.RejectVideos
	// Party and Chill come from public mood playlists: they work without an account too.
	style := r.Style()
	accountOK := !room.StyleNeedsAccount(style) || now.UnixNano() >= rh.h.forYouOffUntil.Load()
	if fy := rh.h.opts.ForYou; fy != nil && rh.forYouSkip != skipKey(seed) && accountOK {
		rh.refilling = true
		ctx, exclude := rh.ctx, r.AutoplayExclude(rh.h.opts.Now())
		go func() {
			ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
			defer cancel()
			songs, err := fy.ForYou(ctx, RadioLimit, exclude, allowVideos, style)
			rh.post(cmdRadio{seed: seed, songs: songs, err: err, forYou: true})
		}()
		return
	}
	// Song radio needs a seed: the current song, else recently played ones, else a request. Seeds
	// that gave nothing new are skipped until the current song changes.
	if rh.exhaustedFor != seed {
		rh.exhausted, rh.exhaustedFor = map[string]bool{}, seed
	}
	radioSeed := ""
	for _, s := range r.RadioSeeds(6) {
		if !rh.exhausted[s] {
			radioSeed = s
			break
		}
	}
	if rh.h.radio == nil || radioSeed == "" {
		return
	}
	rh.refilling = true
	radio, ctx := rh.h.radio, rh.ctx
	go func() {
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		songs, err := radio.Radio(ctx, radioSeed, RadioLimit, allowVideos)
		rh.post(cmdRadio{seed: radioSeed, songs: songs, err: err})
	}()
}

func (rh *RoomHub) handleRadio(res cmdRadio) {
	rh.refilling = false
	opts := rh.h.opts
	now := opts.Now()
	if res.forYou && res.err != nil {
		if code := errorCode(res.err); code == "not_connected" || code == "login_expired" {
			if code == "login_expired" {
				rh.log.Warn("YouTube Music login expired: autoplay uses song radio until ./scripts/connect-ytmusic.sh is run again")
			}
			rh.h.forYouOffUntil.Store(now.Add(opts.ForYouRetry).UnixNano())
		} else {
			rh.log.Warn("autoplay for-you failed; using song radio", "err", res.err)
			rh.forYouSkip = skipKey(res.seed)
		}
		rh.maybeRefill() // fall back to the song's radio right away
		return
	}
	if res.err != nil {
		rh.log.Warn("autoplay radio failed", "err", res.err)
		rh.refillRetryAt = now.Add(opts.RefillBackoff)
		return
	}
	added := rh.room.AddAutoplay(res.songs, now, opts.NewID, max(0, opts.AutoplayTarget-len(rh.room.Queue)))
	if added == 0 && res.forYou {
		rh.forYouSkip = skipKey(res.seed) // nothing new from the account for now: radio for this song
		rh.maybeRefill()
		return
	}
	if added == 0 {
		// Same seed would return the same tracks: try the next seed right away; once every seed is
		// used up, wait for the current song to change.
		if rh.exhausted == nil {
			rh.exhausted = map[string]bool{}
		}
		rh.exhausted[res.seed] = true
		rh.maybeRefill()
		if !rh.refilling {
			rh.refillRetryAt = now.Add(opts.RefillBackoff)
		}
		return
	}
	source := "radio"
	if res.forYou {
		source = "foryou"
	}
	rh.log.Info("autoplay refilled", "source", source, "added", added, "queue", len(rh.room.Queue))
	nowChanged := false
	// The queue ran dry mid-party (something played before): start the first autoplay song.
	if rh.room.NowPlaying == nil && rh.room.LastPlayedVideoID != "" {
		rh.advance(false)
		nowChanged = true
	}
	rh.persistNow()
	rh.broadcastQueue()
	if nowChanged {
		rh.broadcastNowPlaying()
	}
}

// --- broadcasting ---

func (rh *RoomHub) queueMsg(viewer *Client) []byte {
	return rh.queueMsgFor(viewer, rh.presentIDs())
}

// VoteOffLeaveGrace: someone who left less than this long ago still counts as present for vote-offs,
// so a refresh or a dropped phone connection doesn't lower the number of remove votes needed.
var VoteOffLeaveGrace = 30 * time.Second

// presentIDs: the people in the party (public IDs, tabs merged) for vote-offs: connected now, or
// left less than VoteOffLeaveGrace ago and not banned.
func (rh *RoomHub) presentIDs() []string {
	seen := make(map[string]bool, len(rh.clients))
	out := make([]string, 0, len(rh.clients))
	for c := range rh.clients {
		if !seen[c.publicID] {
			seen[c.publicID] = true
			out = append(out, c.publicID)
		}
	}
	now := rh.h.opts.Now()
	for id, at := range rh.lastSeen {
		if !seen[id] && now.Sub(at) < VoteOffLeaveGrace && !slices.Contains(rh.room.BannedGuests, id) {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

// scheduleVoteOffCheck rechecks vote-offs once a leave is past VoteOffLeaveGrace.
func (rh *RoomHub) scheduleVoteOffCheck() {
	if !rh.room.HasRemoveVotes() {
		return
	}
	if rh.voteOffTimer != nil {
		rh.voteOffTimer.Stop()
	}
	rh.voteOffTimer = time.NewTimer(VoteOffLeaveGrace + 500*time.Millisecond)
	rh.voteOffC = rh.voteOffTimer.C
}

func (rh *RoomHub) queueMsgFor(viewer *Client, present []string) []byte {
	q := make([]QueueItemDTO, len(rh.room.Queue))
	for i := range rh.room.Queue {
		q[i] = toDTO(rh.room, rh.code, &rh.room.Queue[i], viewer.guestID, present)
	}
	return encode(TypeQueueUpdated, QueueUpdatedPayload{
		Queue: q, Locked: rh.room.Locked, SongLimit: rh.room.SongLimit, AcceptVideos: !rh.room.RejectVideos,
		AutoplayStyle: rh.room.Style(), HostAudioOnly: rh.room.HostAudioOnly,
	})
}

// advance starts the next song and resets the timeline to 0 (playing).
func (rh *RoomHub) advance(currentFailed bool) *room.QueueItem {
	prev := rh.room.Advance(currentFailed)
	rh.room.SetPosition(0, rh.h.opts.Now(), false)
	return prev
}

// TimelineTolerance: host heartbeats closer than this to the predicted position aren't rebroadcast.
const TimelineTolerance = 750 * time.Millisecond

func (rh *RoomHub) nowPlayingMsg(viewer *Client) []byte {
	now := rh.h.opts.Now()
	p := NowPlayingPayload{Paused: rh.room.Paused, PositionMs: rh.room.Position(now), ServerTime: now.UnixMilli()}
	if np := rh.room.NowPlaying; np != nil {
		d := toDTO(rh.room, rh.code, np, viewer.guestID, nil)
		p.Item = &d
	}
	return encode(TypeNowPlaying, p)
}

// broadcastQueue sends each client its own view (votedByMe/addedByMe differ per viewer).
func (rh *RoomHub) broadcastQueue() {
	present := rh.presentIDs()
	for c := range rh.clients {
		rh.sendTo(c, rh.queueMsgFor(c, present))
	}
}

func (rh *RoomHub) broadcastNowPlaying() {
	for c := range rh.clients {
		rh.sendTo(c, rh.nowPlayingMsg(c))
	}
	rh.broadcastHistory()
	rh.refreshLike()
}

// maybeListened sends the current song to the account's watch history once it really played
// (HistoryMinPlay, or half a short song). Only autoplay songs and the host's own picks/imports:
// guests' requests don't shape the owner's recommendations. Once per queue item, in the background.
func (rh *RoomHub) maybeListened(positionMs int64) {
	rec := rh.h.opts.History
	np := rh.room.NowPlaying
	if rec == nil || np == nil || rh.listened == np.ID || !(np.IsAutoplay || np.ByHost) {
		return
	}
	need := HistoryMinPlay.Milliseconds()
	if half := int64(np.Song.DurationSeconds) * 500; half > 0 && half < need {
		need = half
	}
	if positionMs < need {
		return
	}
	rh.listened = np.ID
	vid, title := np.Song.VideoID, np.Song.Title
	ctx := rh.ctx
	go func() {
		ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		if err := rec.AddHistory(ctx, vid); err != nil {
			switch errorCode(err) {
			case "not_connected", "login_expired":
				rh.log.Debug("watch history skipped (no working YouTube Music login)", "videoId", vid)
			default:
				rh.log.Warn("couldn't add the song to the YouTube Music history", "videoId", vid, "err", err)
			}
			return
		}
		rh.log.Info("added to the YouTube Music history", "title", title)
	}()
}

func (rh *RoomHub) historyMsg() []byte {
	h := rh.room.History
	items := make([]PlayedDTO, len(h))
	for i, p := range h {
		items[i] = PlayedDTO{ID: p.ItemID, Song: p.Song, IsAutoplay: p.IsAutoplay, ByHost: p.ByHost, Imported: p.Imported, PlayedAt: p.PlayedAt}
		if p.AddedBy != nil {
			items[i].AddedBy = &GuestDTO{PublicID: room.PublicID(rh.code, p.AddedBy.GuestID), Nickname: p.AddedBy.Nickname}
		}
	}
	return encode(TypeHistory, HistoryPayload{Items: items})
}

// broadcastHistory sends the Played list when it changed (a song ended); it's the same for everyone.
func (rh *RoomHub) broadcastHistory() {
	key := ""
	if h := rh.room.History; len(h) > 0 {
		key = fmt.Sprintf("%d:%s", len(h), h[len(h)-1].ItemID)
	}
	if key == rh.historySent {
		return
	}
	rh.historySent = key
	msg := rh.historyMsg()
	for c := range rh.clients {
		rh.sendTo(c, msg)
	}
}

// refreshLike fetches (in the background) whether the host's account likes the current song,
// once per song, and sends it to the host tab.
func (rh *RoomHub) refreshLike() {
	acct := rh.h.opts.Account
	np := rh.room.NowPlaying
	if acct == nil || rh.host == nil || np == nil || np.Song.VideoID == rh.likeFor {
		return
	}
	vid := np.Song.VideoID
	rh.likeFor = vid
	ctx := rh.ctx
	go func() {
		ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		rating, err := acct.Rating(ctx, vid)
		res := cmdLike{videoID: vid, rating: rating, available: true}
		if err != nil {
			code := errorCode(err)
			res.expired = code == "login_expired"
			res.available = code != "not_connected" && !res.expired
			if res.available {
				rh.log.Warn("like status failed", "err", err)
			}
		}
		rh.post(res)
	}()
}

func (rh *RoomHub) handleLike(res cmdLike) {
	if rh.host == nil {
		return
	}
	if res.err != nil {
		switch errorCode(res.err) {
		case "not_connected":
			rh.sendTo(rh.host, encode(TypeLikeStatus, LikeStatusPayload{VideoID: res.videoID}))
			return
		case "login_expired":
			rh.log.Warn("YouTube Music login expired: likes and personal autoplay are off until ./scripts/connect-ytmusic.sh is run again")
			rh.sendTo(rh.host, encode(TypeLikeStatus, LikeStatusPayload{VideoID: res.videoID, Expired: true}))
			return
		}
		rh.sendTo(rh.host, errorMsg(CodeLikeFailed, "couldn't update the rating on YouTube Music", res.reqID))
		return
	}
	// YouTube Music's read API never reports dislikes (likeStatus stays INDIFFERENT), so the room's
	// own dislike list fills that in.
	disliked := res.rating == RatingDislike || (res.rating != RatingLike && slices.Contains(rh.room.Disliked, res.videoID))
	rh.sendTo(rh.host, encode(TypeLikeStatus, LikeStatusPayload{VideoID: res.videoID, Liked: res.rating == RatingLike, Disliked: disliked, Available: res.available, Expired: res.expired}))
}

func (rh *RoomHub) broadcast(msg []byte) {
	for c := range rh.clients {
		rh.sendTo(c, msg)
	}
}

// sendTo queues a message; a client whose buffer is full is too slow and gets disconnected
// (close 1013 "try again later": the client should reconnect and receive a fresh snapshot).
func (rh *RoomHub) sendTo(c *Client, msg []byte) {
	if _, ok := rh.clients[c]; !ok {
		return
	}
	if !c.trySend(msg) {
		rh.log.Warn("dropping slow client", "publicId", c.publicID)
		rh.dropClient(c, nil, websocket.CloseTryAgainLater, "too slow")
	}
}

// dropClient unregisters c and closes its connection, optionally sending a final message first.
func (rh *RoomHub) dropClient(c *Client, finalMsg []byte, closeCode int, closeText string) {
	if _, ok := rh.clients[c]; !ok {
		return
	}
	delete(rh.clients, c)
	if rh.lastSeen == nil {
		rh.lastSeen = map[string]time.Time{}
	}
	rh.lastSeen[c.publicID] = rh.h.opts.Now()
	if finalMsg != nil {
		c.trySend(finalMsg)
	}
	c.shutdown(closeCode, closeText)
	if c == rh.host {
		rh.host = nil
		rh.startGrace()
	}
	rh.broadcastRoster()
	if len(rh.clients) == 0 {
		rh.startIdle()
	}
}

// recheckVoteOffs runs after someone leaves (not after a host tab is replaced, which only briefly
// lowers the head count, nor for a slow client, which reconnects): fewer people means fewer remove votes needed, so a
// song may go now; otherwise songs with remove votes get their new "n/needed".
func (rh *RoomHub) recheckVoteOffs() {
	if len(rh.clients) == 0 || !rh.room.HasRemoveVotes() {
		return
	}
	now := rh.h.opts.Now()
	gone := rh.room.ApplyVoteOffs(rh.presentIDs(), now)
	for _, it := range gone {
		rh.notifyVotedOff(it)
	}
	if len(gone) > 0 {
		rh.room.Touch(now, rh.h.opts.RoomTTL)
		rh.persistNow()
	}
	rh.broadcastQueue()
}

// notifyVotedOff tells the adder's tabs (only them) that the party voted their song off.
func (rh *RoomHub) notifyVotedOff(it room.QueueItem) {
	rh.log.Info("song voted off", "videoId", it.Song.VideoID)
	if it.AddedBy == nil {
		return
	}
	msg := errorMsg(CodeSongVotedOff, fmt.Sprintf("The party voted your song %q off.", it.Song.Title), "")
	for cl := range rh.clients {
		if cl.guestID == it.AddedBy.GuestID {
			rh.sendTo(cl, msg)
		}
	}
}

// --- lifecycle ---

func (rh *RoomHub) startGrace() {
	rh.stopGrace()
	rh.graceTimer = time.NewTimer(rh.h.opts.HostGrace)
	rh.graceC = rh.graceTimer.C
}

func (rh *RoomHub) stopGrace() {
	if rh.graceTimer != nil {
		rh.graceTimer.Stop()
	}
	rh.graceTimer, rh.graceC = nil, nil
}

func (rh *RoomHub) startIdle() {
	rh.stopIdle()
	rh.idleTimer = time.NewTimer(rh.h.opts.IdleUnload)
	rh.idleC = rh.idleTimer.C
}

func (rh *RoomHub) stopIdle() {
	if rh.idleTimer != nil {
		rh.idleTimer.Stop()
	}
	rh.idleTimer, rh.idleC = nil, nil
}

func (rh *RoomHub) persistNow() { rh.persist.submit(rh.room.Clone()) }

// stop disconnects all clients with closeCode (0: none connected), flushes state, and unloads.
func (rh *RoomHub) stop(closeCode int, closeText string) {
	for c := range rh.clients {
		delete(rh.clients, c)
		c.shutdown(closeCode, closeText)
	}
	rh.host = nil
	rh.persist.close()
	rh.finish()
}

// closeRoom ends the party: notify everyone, delete the room, unload.
func (rh *RoomHub) closeRoom(reason string) {
	msg := encode(TypeRoomClosed, RoomClosedPayload{Reason: reason})
	for c := range rh.clients {
		delete(rh.clients, c)
		c.trySend(msg)
		c.shutdown(CloseRoomClosed, reason)
	}
	rh.host = nil
	rh.persist.close() // flush first so a late save can't race the delete
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := rh.h.store.Delete(ctx, rh.code); err != nil {
		rh.log.Error("delete room failed", "err", err)
	}
	rh.finish()
}

func (rh *RoomHub) finish() {
	rh.stopGrace()
	rh.stopIdle()
	rh.cancel()
	rh.h.removeRoom(rh)
	close(rh.done)
}

// persister saves the latest room snapshot in the background (write-behind), so Mongo latency
// never delays broadcasts. Only the newest snapshot matters, so pending ones are replaced.
type persister struct {
	store    Store
	log      *slog.Logger
	ch       chan *room.Room
	gone     chan struct{} // closed when the document no longer exists (TTL-deleted)
	goneOnce sync.Once
	finished chan struct{}
}

func newPersister(store Store, log *slog.Logger) *persister {
	return &persister{store: store, log: log, ch: make(chan *room.Room, 1), gone: make(chan struct{}), finished: make(chan struct{})}
}

func (p *persister) run() {
	defer close(p.finished)
	for snap := range p.ch {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		err := p.store.Save(ctx, snap)
		cancel()
		switch {
		case errors.Is(err, room.ErrNotFound):
			p.goneOnce.Do(func() { close(p.gone) })
		case err != nil:
			p.log.Error("persist room failed", "err", err)
		}
	}
}

// submit replaces any pending snapshot. Called only from the actor goroutine (single producer).
func (p *persister) submit(snap *room.Room) {
	select {
	case p.ch <- snap:
	default:
		select {
		case <-p.ch:
		default:
		}
		p.ch <- snap
	}
}

// close flushes the pending snapshot and waits for the persister to exit.
func (p *persister) close() {
	close(p.ch)
	<-p.finished
}

// startImport fetches a playlist in the background (it can take seconds) and reports back.
func (rh *RoomHub) startImport(c *Client, reqID, kind, id string) {
	rh.importing = true
	importer, ctx := rh.h.opts.Importer, rh.ctx
	go func() {
		ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
		defer cancel()
		var (
			title string
			songs []room.Song
			total int
			err   error
		)
		if kind == ImportMix {
			title, songs, total, err = importer.Mix(ctx, id, MixLimit)
		} else {
			title, songs, total, err = importer.Playlist(ctx, id, ImportLimit)
		}
		rh.post(cmdImport{c: c, reqID: reqID, mix: kind == ImportMix, title: title, songs: songs, total: total, err: err})
	}()
}

func (rh *RoomHub) handleImport(res cmdImport) {
	rh.importing = false
	_, connected := rh.clients[res.c]
	if res.err != nil {
		rh.log.Warn("playlist import failed", "err", res.err)
		if connected {
			msg := "couldn't import that playlist"
			var se interface{ PublicMessage() string }
			if errors.As(res.err, &se) {
				msg = se.PublicMessage()
			}
			rh.sendTo(res.c, errorMsg(CodeImportFailed, msg, res.reqID))
		}
		return
	}
	host := room.Actor{GuestID: res.c.guestID, Nickname: res.c.nickname, IsHost: true}
	added, skipped := rh.room.AddImported(res.songs, host, rh.h.opts.Now(), rh.h.opts.NewID, ImportLimit)
	skipped += max(0, res.total-len(res.songs)) // filtered by the search service (uploads, too long…)
	rh.log.Info("playlist imported", "title", res.title, "added", added, "skipped", skipped)
	if added > 0 {
		rh.room.Touch(rh.h.opts.Now(), rh.h.opts.RoomTTL)
		rh.persistNow()
		rh.broadcastQueue()
	}
	if connected {
		rh.sendTo(res.c, encode(TypeImportDone, ImportDonePayload{Title: res.title, Added: added, Skipped: skipped}))
	}
}

// isCohost reports whether a connected person (by public ID) joined with the co-host nickname.
func (rh *RoomHub) isCohost(publicID string) bool {
	for c := range rh.clients {
		if c.publicID == publicID && c.cohost {
			return true
		}
	}
	return false
}

// errorCode extracts a stable error code (e.g. search.Error's) without importing that package.
func errorCode(err error) string {
	var ce interface{ ErrorCode() string }
	if errors.As(err, &ce) {
		return ce.ErrorCode()
	}
	return ""
}

// skipKey marks "ForYou gave nothing for this seed"; never equal to the zero value, so a fresh
// room with no seed yet still asks ForYou once.
func skipKey(seed string) string { return "seed:" + seed }
