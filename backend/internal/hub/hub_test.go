package hub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/Erickln/Synthicate/backend/internal/room"
)

// ---------- fakes ----------

type memStore struct {
	mu      sync.Mutex
	rooms   map[string]*room.Room
	saves   int
	deleted []string
}

func (m *memStore) GetByCode(_ context.Context, code string) (*room.Room, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rm, ok := m.rooms[code]
	if !ok {
		return nil, room.ErrNotFound
	}
	return rm.Clone(), nil
}

func (m *memStore) Save(_ context.Context, rm *room.Room) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.rooms[rm.RoomCode]; !ok {
		return room.ErrNotFound
	}
	m.rooms[rm.RoomCode] = rm.Clone()
	m.saves++
	return nil
}

func (m *memStore) Delete(_ context.Context, code string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.rooms, code)
	m.deleted = append(m.deleted, code)
	return nil
}

func (m *memStore) snapshot(code string) *room.Room {
	m.mu.Lock()
	defer m.mu.Unlock()
	if rm, ok := m.rooms[code]; ok {
		return rm.Clone()
	}
	return nil
}

type fakeRadio struct {
	mu     sync.Mutex
	songs  []room.Song
	err    error
	seeds  []string
	videos []bool                 // allowVideos of each call
	bySeed map[string][]room.Song // if set, per-seed results (else songs)
	gate   chan struct{}          // if non-nil, Radio waits for it
}

func (f *fakeRadio) Radio(ctx context.Context, videoID string, _ int, allowVideos bool) ([]room.Song, error) {
	f.mu.Lock()
	f.seeds = append(f.seeds, videoID)
	f.videos = append(f.videos, allowVideos)
	gate, songs, err := f.gate, f.songs, f.err
	if f.bySeed != nil {
		songs = f.bySeed[videoID]
	}
	f.mu.Unlock()
	if gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return songs, err
}

func (f *fakeRadio) seedList() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string{}, f.seeds...)
}

// ---------- harness ----------

const testCode = "ABCD"

type env struct {
	t     *testing.T
	hub   *Hub
	srv   *httptest.Server
	store *memStore
	radio *fakeRadio
	token string
}

func newEnv(t *testing.T, mutate ...func(*Options)) *env {
	t.Helper()
	token := room.NewHostToken()
	now := time.Now().UTC()
	rm := &room.Room{RoomCode: testCode, HostTokenHash: room.HashToken(token), CreatedAt: now, UpdatedAt: now, ExpiresAt: now.Add(time.Hour)}
	normalize(rm)
	store := &memStore{rooms: map[string]*room.Room{testCode: rm}}
	radio := &fakeRadio{}
	opts := Options{
		HostGrace:     150 * time.Millisecond,
		IdleUnload:    300 * time.Millisecond,
		ExpiryCheck:   50 * time.Millisecond,
		RefillBackoff: 50 * time.Millisecond,
		Logger:        slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	for _, m := range mutate {
		m(&opts)
	}
	h := New(store, radio, opts)
	srv := httptest.NewServer(h.Handler())
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = h.Shutdown(ctx)
		srv.Close()
	})
	return &env{t: t, hub: h, srv: srv, store: store, radio: radio, token: token}
}

type inMsg struct {
	Envelope
	raw       []byte
	closed    bool // the connection ended; closeCode is set
	closeCode int  // websocket close code, or -1 for a non-close error
}

type wsc struct {
	t         *testing.T
	name      string
	conn      *websocket.Conn
	msgs      chan inMsg // messages and, last, the close event, in arrival order
	publicID  string
	joinedRaw []byte
}

func (e *env) wsURL() string {
	return "ws" + strings.TrimPrefix(e.srv.URL, "http") + "/?room=" + testCode
}

// dialRaw connects without joining.
func (e *env) dialRaw(name string) *wsc {
	e.t.Helper()
	conn, resp, err := websocket.DefaultDialer.Dial(e.wsURL(), nil)
	if err != nil {
		e.t.Fatalf("%s dial: %v (resp=%v)", name, err, resp)
	}
	c := &wsc{t: e.t, name: name, conn: conn, msgs: make(chan inMsg, 512)}
	go func() {
		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				code := -1
				var ce *websocket.CloseError
				if errors.As(err, &ce) {
					code = ce.Code
				}
				c.msgs <- inMsg{closed: true, closeCode: code}
				return
			}
			var m inMsg
			_ = json.Unmarshal(data, &m.Envelope)
			m.raw = data
			c.msgs <- m
		}
	}()
	e.t.Cleanup(func() { _ = conn.Close() })
	return c
}

// join connects, sends join_room, and waits for `joined` (the snapshot messages stay queued).
func (e *env) join(name, token string) *wsc {
	e.t.Helper()
	c := e.dialRaw(name)
	c.send(TypeJoinRoom, JoinPayload{GuestID: "guest-" + name + "-0000", Nickname: name, HostToken: token}, "")
	var j JoinedPayload
	m := c.expectPayload(TypeJoined, &j)
	c.publicID = j.PublicID
	c.joinedRaw = m.Payload
	return c
}

func (e *env) host() *wsc { return e.join("host", e.token) }

func (c *wsc) send(msgType string, payload any, reqID string) {
	c.t.Helper()
	env := map[string]any{"type": msgType, "payload": payload}
	if reqID != "" {
		env["requestId"] = reqID
	}
	if err := c.conn.WriteJSON(env); err != nil {
		c.t.Fatalf("%s send %s: %v", c.name, msgType, err)
	}
}

const waitFor = 2 * time.Second

// next returns the next message or close event; it fails the test on timeout.
func (c *wsc) next(what string, deadline <-chan time.Time) inMsg {
	c.t.Helper()
	select {
	case m := <-c.msgs:
		return m
	case <-deadline:
		c.t.Fatalf("%s: timed out waiting for %s", c.name, what)
	}
	return inMsg{}
}

// expectMatch skips messages until one of msgType satisfies pred.
func (c *wsc) expectMatch(msgType, desc string, pred func(inMsg) bool) inMsg {
	c.t.Helper()
	deadline := time.After(waitFor)
	for {
		m := c.next(msgType+" "+desc, deadline)
		if m.closed {
			c.t.Fatalf("%s: connection closed (%d) while waiting for %s %s", c.name, m.closeCode, msgType, desc)
		}
		if m.Type == msgType && pred(m) {
			return m
		}
	}
}

func (c *wsc) expect(msgType string) inMsg {
	c.t.Helper()
	return c.expectMatch(msgType, "", func(inMsg) bool { return true })
}

func (c *wsc) expectPayload(msgType string, v any) inMsg {
	c.t.Helper()
	m := c.expect(msgType)
	if err := json.Unmarshal(m.Payload, v); err != nil {
		c.t.Fatalf("%s: bad %s payload %s: %v", c.name, msgType, m.Payload, err)
	}
	return m
}

// expectQueue waits for a queue_updated satisfying pred.
func (c *wsc) expectQueue(desc string, pred func(QueueUpdatedPayload) bool) QueueUpdatedPayload {
	c.t.Helper()
	var p QueueUpdatedPayload
	c.expectMatch(TypeQueueUpdated, desc, func(m inMsg) bool {
		p = QueueUpdatedPayload{}
		_ = json.Unmarshal(m.Payload, &p)
		return pred(p)
	})
	return p
}

func (c *wsc) expectNowPlaying(desc string, pred func(NowPlayingPayload) bool) NowPlayingPayload {
	c.t.Helper()
	var p NowPlayingPayload
	c.expectMatch(TypeNowPlaying, desc, func(m inMsg) bool {
		p = NowPlayingPayload{}
		_ = json.Unmarshal(m.Payload, &p)
		return pred(p)
	})
	return p
}

// expectError waits for the next error message and checks its code.
func (c *wsc) expectError(code string) ErrorPayload {
	c.t.Helper()
	var p ErrorPayload
	m := c.expect(TypeError)
	_ = json.Unmarshal(m.Payload, &p)
	if p.Code != code {
		c.t.Fatalf("%s: got error %q (%s), want %q", c.name, p.Code, p.Message, code)
	}
	return p
}

// expectClose skips messages until the connection closes, and checks the close code.
func (c *wsc) expectClose(code int) {
	c.t.Helper()
	deadline := time.After(waitFor)
	for {
		m := c.next(fmt.Sprintf("close %d", code), deadline)
		if !m.closed {
			continue
		}
		if m.closeCode != code {
			c.t.Fatalf("%s: close code %d, want %d", c.name, m.closeCode, code)
		}
		return
	}
}

// expectNo asserts no message of msgType arrives within d.
func (c *wsc) expectNo(msgType string, d time.Duration) {
	c.t.Helper()
	deadline := time.After(d)
	for {
		select {
		case m := <-c.msgs:
			if !m.closed && m.Type == msgType {
				c.t.Fatalf("%s: unexpected %s: %s", c.name, msgType, m.Payload)
			}
		case <-deadline:
			return
		}
	}
}

func song(id string) room.Song {
	return room.Song{VideoID: (id + "___________")[:11], Title: "Song " + id, Artist: "A", DurationSeconds: 180}
}

func titles(q QueueUpdatedPayload) string {
	out := make([]string, len(q.Queue))
	for i, it := range q.Queue {
		out[i] = it.Song.Title
	}
	return strings.Join(out, ",")
}

func hasTitles(want string) func(QueueUpdatedPayload) bool {
	return func(q QueueUpdatedPayload) bool { return titles(q) == want }
}

func eventually(t *testing.T, desc string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(waitFor)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out: %s", desc)
}

// ---------- tests ----------

func TestJoinSnapshot(t *testing.T) {
	e := newEnv(t)
	g := e.join("ann", "")
	var q QueueUpdatedPayload
	g.expectPayload(TypeQueueUpdated, &q)
	var np NowPlayingPayload
	g.expectPayload(TypeNowPlaying, &np)
	var hs HostStatusPayload
	g.expectPayload(TypeHostStatus, &hs)
	if len(q.Queue) != 0 || q.Locked || np.Item != nil || hs.Connected {
		t.Fatalf("snapshot: q=%+v np=%+v hs=%+v", q, np, hs)
	}
	if g.publicID != room.PublicID(testCode, "guest-ann-0000") {
		t.Errorf("publicId = %q", g.publicID)
	}
	// Host joining announces itself to existing guests.
	h := e.host()
	var hj HostStatusPayload
	g.expectPayload(TypeHostStatus, &hj)
	if !hj.Connected {
		t.Error("guest not told host connected")
	}
	_ = h
}

func TestAddSongBroadcastsPersonalizedQueueWithoutLeakingIDs(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	a := e.join("ann", "")
	b := e.join("bob", "")
	a.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")

	qa := a.expectQueue("ann sees s1", hasTitles("Song s1"))
	qb := b.expectQueue("bob sees s1", hasTitles("Song s1"))
	h.expectQueue("host sees s1", hasTitles("Song s1"))
	ia, ib := qa.Queue[0], qb.Queue[0]
	if !ia.AddedByMe || !ia.VotedByMe || ia.Votes != 1 {
		t.Errorf("ann view: %+v", ia)
	}
	if ib.AddedByMe || ib.VotedByMe || ib.Votes != 1 {
		t.Errorf("bob view: %+v", ib)
	}
	if ib.AddedBy == nil || ib.AddedBy.PublicID != a.publicID || ib.AddedBy.Nickname != "ann" {
		t.Errorf("addedBy = %+v", ib.AddedBy)
	}

	// Bob adds the same song -> upvote; ann's view shows 2 votes.
	b.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	m := a.expect(TypeQueueUpdated)
	if strings.Contains(string(m.raw), "guest-ann") || strings.Contains(string(m.raw), "guest-bob") {
		t.Fatalf("raw guest IDs leaked: %s", m.raw)
	}
	var q QueueUpdatedPayload
	_ = json.Unmarshal(m.Payload, &q)
	if q.Queue[0].Votes != 2 {
		t.Errorf("votes = %d, want 2", q.Queue[0].Votes)
	}
}

func TestVotesReorderQueue(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	a, b, c := e.join("ann", ""), e.join("bob", ""), e.join("cid", "")
	a.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	h.expectQueue("s1", hasTitles("Song s1"))
	b.send(TypeAddSong, AddSongPayload{Song: song("s2")}, "")
	q := h.expectQueue("s1,s2", hasTitles("Song s1,Song s2"))
	s2 := q.Queue[1].ID
	c.send(TypeToggleVote, ItemPayload{ItemID: s2}, "")
	h.expectQueue("s2 first", hasTitles("Song s2,Song s1"))
	c.send(TypeToggleVote, ItemPayload{ItemID: s2}, "") // toggle off
	h.expectQueue("back to s1 first", hasTitles("Song s1,Song s2"))
	c.send(TypeToggleVote, ItemPayload{ItemID: "nope"}, "v1")
	if p := c.expectError(room.CodeItemNotFound); p.RequestID != "v1" {
		t.Errorf("requestId = %q", p.RequestID)
	}
}

func TestPopNextIsIdempotent(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	g := e.join("ann", "")
	g.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	g.send(TypeAddSong, AddSongPayload{Song: song("s2")}, "")
	h.expectQueue("s1,s2", hasTitles("Song s1,Song s2"))

	h.send(TypeHostPopNext, CurrentItemPayload{CurrentItemID: ""}, "")
	// Server order per change: queue_updated, then now_playing.
	g.expectQueue("s2 left", hasTitles("Song s2"))
	np := g.expectNowPlaying("s1 playing", func(p NowPlayingPayload) bool { return p.Item != nil })
	if np.Item.Song.Title != "Song s1" {
		t.Fatalf("now playing %q", np.Item.Song.Title)
	}
	h.expectNowPlaying("host s1", func(p NowPlayingPayload) bool { return p.Item != nil })

	// Duplicate ENDED (stale id "") must not skip s1: host gets a resync, guests get nothing.
	h.send(TypeHostPopNext, CurrentItemPayload{CurrentItemID: ""}, "")
	resync := h.expectNowPlaying("resync", func(NowPlayingPayload) bool { return true })
	if resync.Item == nil || resync.Item.ID != np.Item.ID {
		t.Fatalf("resync = %+v", resync.Item)
	}
	g.expectNo(TypeNowPlaying, 150*time.Millisecond)

	h.send(TypeHostPopNext, CurrentItemPayload{CurrentItemID: np.Item.ID}, "")
	g.expectNowPlaying("s2 playing", func(p NowPlayingPayload) bool { return p.Item != nil && p.Item.Song.Title == "Song s2" })
}

func TestCapAndLockErrorsEchoRequestID(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	a, b := e.join("ann", ""), e.join("bob", "")
	h.send(TypeHostSongLimit, SongLimitPayload{Limit: 3}, "")
	a.expectQueue("limit 3 announced", func(q QueueUpdatedPayload) bool { return q.SongLimit == 3 })
	for i := 1; i <= 3; i++ {
		a.send(TypeAddSong, AddSongPayload{Song: song(fmt.Sprintf("a%d", i))}, "")
	}
	h.expectQueue("3 songs", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 3 })
	a.send(TypeAddSong, AddSongPayload{Song: song("a4")}, "req-4")
	if p := a.expectError(room.CodeCapReached); p.RequestID != "req-4" {
		t.Errorf("requestId = %q", p.RequestID)
	}

	h.send(TypeHostLockQueue, LockPayload{Locked: true}, "")
	b.expectQueue("locked", func(q QueueUpdatedPayload) bool { return q.Locked })
	b.send(TypeAddSong, AddSongPayload{Song: song("b1")}, "req-b")
	if p := b.expectError(room.CodeQueueLocked); p.RequestID != "req-b" {
		t.Errorf("requestId = %q", p.RequestID)
	}
	// Voting still works while locked.
	q := h.expectQueue("locked (host view)", func(q QueueUpdatedPayload) bool { return q.Locked })
	b.send(TypeToggleVote, ItemPayload{ItemID: q.Queue[2].ID}, "")
	b.expectQueue("vote while locked", func(q QueueUpdatedPayload) bool { return q.Queue[0].VotedByMe })

	// Invalid song (too long) is rejected.
	long := song("x")
	long.DurationSeconds = 601
	h.send(TypeAddSong, AddSongPayload{Song: long}, "")
	h.expectError(room.CodeInvalidSong)
}

func TestGuestCannotUseHostCommands(t *testing.T) {
	e := newEnv(t)
	g := e.join("ann", "")
	for _, typ := range []string{TypeHostSkip, TypeHostPopNext, TypeHostCloseRoom, TypeHostLockQueue, TypeSongError, TypeHostBanGuest,
		TypeHostMoveSong, TypeHostUnpinSong, TypeHostSongLimit} {
		g.send(typ, map[string]any{}, "r-"+typ)
		if p := g.expectError(CodeNotHost); p.RequestID != "r-"+typ {
			t.Errorf("%s: requestId %q", typ, p.RequestID)
		}
	}
}

func TestInvalidHostToken(t *testing.T) {
	e := newEnv(t)
	c := e.dialRaw("fake")
	c.send(TypeJoinRoom, JoinPayload{GuestID: "guest-fake-0000", HostToken: "not-the-token"}, "")
	c.expectError(CodeInvalidHostToken)
	c.expectClose(CloseInvalidHostToken)
}

func TestSecondHostReplacesFirst(t *testing.T) {
	e := newEnv(t)
	h1 := e.host()
	g := e.join("ann", "")
	g.expect(TypeHostStatus) // snapshot: connected
	h2 := e.join("host2", e.token)
	h1.expectError(CodeHostReplaced)
	h1.expectClose(CloseHostReplaced)
	g.expectNo(TypeHostStatus, 300*time.Millisecond) // no disconnect flash
	h2.send(TypeHostPause, struct{}{}, "")
	g.expectNowPlaying("paused by new host", func(p NowPlayingPayload) bool { return p.Paused })
}

func TestHostDisconnectGraceAndReconnect(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	g := e.join("ann", "")
	var hs HostStatusPayload
	g.expectPayload(TypeHostStatus, &hs)
	if !hs.Connected {
		t.Fatal("host should be connected")
	}
	_ = h.conn.Close()
	g.expectNo(TypeHostStatus, 80*time.Millisecond) // still within the 150ms grace
	g.expectPayload(TypeHostStatus, &hs)
	if hs.Connected {
		t.Fatal("expected host disconnected after grace")
	}
	e.host()
	g.expectPayload(TypeHostStatus, &hs)
	if !hs.Connected {
		t.Fatal("expected host reconnected")
	}

	// A quick refresh (reconnect within the grace) shows nothing to guests.
	h2 := e.host()
	_ = h2
	g.expectNo(TypeHostStatus, 300*time.Millisecond)
}

func TestAutoplayRefillWhenQueueEmpties(t *testing.T) {
	e := newEnv(t)
	e.radio.songs = []room.Song{song("r1"), song("r2"), song("r3")}
	h := e.host()
	g := e.join("ann", "")
	g.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	h.expectQueue("s1", hasTitles("Song s1"))
	h.send(TypeHostPopNext, CurrentItemPayload{}, "")
	np := h.expectNowPlaying("s1", func(p NowPlayingPayload) bool { return p.Item != nil })

	// Queue is now empty -> radio seeded with the playing song -> autoplay items appear.
	q := g.expectQueue("autoplay items", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 3 })
	for _, it := range q.Queue {
		if !it.IsAutoplay || it.AddedBy != nil || it.Votes != 0 {
			t.Errorf("bad autoplay item %+v", it)
		}
	}
	for _, seed := range e.radio.seedList() { // seeded by s1: first while queued, then while playing
		if seed != song("s1").VideoID {
			t.Errorf("radio seeds = %v", e.radio.seedList())
		}
	}
	// A real request still outranks autoplay.
	g.send(TypeAddSong, AddSongPayload{Song: song("s2")}, "")
	q = g.expectQueue("real first", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 4 })
	if q.Queue[0].Song.Title != "Song s2" {
		t.Errorf("order = %s", titles(q))
	}
	_ = np
}

func TestAutoplayResumesPlaybackWhenIdle(t *testing.T) {
	e := newEnv(t)
	gate := make(chan struct{})
	e.radio.gate = gate
	e.radio.songs = []room.Song{song("r1")}
	h := e.host()
	h.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	h.expectQueue("s1", hasTitles("Song s1"))
	h.send(TypeHostPopNext, CurrentItemPayload{}, "")
	np := h.expectNowPlaying("s1", func(p NowPlayingPayload) bool { return p.Item != nil })
	// s1 ends while the radio call is still in flight -> nothing playing.
	h.send(TypeHostPopNext, CurrentItemPayload{CurrentItemID: np.Item.ID}, "")
	h.expectNowPlaying("idle", func(p NowPlayingPayload) bool { return p.Item == nil })
	close(gate)
	auto := h.expectNowPlaying("autoplay starts", func(p NowPlayingPayload) bool { return p.Item != nil })
	if !auto.Item.IsAutoplay || auto.Item.Song.Title != "Song r1" {
		t.Errorf("now playing %+v", auto.Item)
	}
}

func TestRadioFailureBacksOff(t *testing.T) {
	e := newEnv(t, func(o *Options) { o.RefillBackoff = time.Hour })
	e.radio.err = errors.New("youtube down")
	h := e.host()
	h.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	h.send(TypeHostPopNext, CurrentItemPayload{}, "")
	h.expectNowPlaying("s1", func(p NowPlayingPayload) bool { return p.Item != nil })
	eventually(t, "one radio call", func() bool { return len(e.radio.seedList()) == 1 })
	for i := 0; i < 5; i++ { // more commands must not hammer the radio
		h.send(TypeHostPause, struct{}{}, "")
		h.send(TypeHostResume, struct{}{}, "")
	}
	time.Sleep(100 * time.Millisecond)
	if n := len(e.radio.seedList()); n != 1 {
		t.Errorf("radio called %d times, want 1 (backoff)", n)
	}
}

func TestSongErrorSkipsAndNotifiesAdder(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	a, b := e.join("ann", ""), e.join("bob", "")
	a.send(TypeAddSong, AddSongPayload{Song: song("bad")}, "")
	h.expectQueue("bad", hasTitles("Song bad"))
	b.send(TypeAddSong, AddSongPayload{Song: song("good")}, "")
	h.expectQueue("bad,good", hasTitles("Song bad,Song good"))
	h.send(TypeHostPopNext, CurrentItemPayload{}, "")
	np := h.expectNowPlaying("bad", func(p NowPlayingPayload) bool { return p.Item != nil })

	h.send(TypeSongError, SongErrorPayload{ItemID: np.Item.ID, ErrorCode: 150}, "")
	p := a.expectError(CodeSongUnplayable)
	if !strings.Contains(p.Message, "Song bad") {
		t.Errorf("message = %q", p.Message)
	}
	b.expectNowPlaying("good", func(p NowPlayingPayload) bool { return p.Item != nil && p.Item.Song.Title == "Song good" })
	b.expectNo(TypeError, 100*time.Millisecond)
	eventually(t, "refund persisted", func() bool {
		s := e.store.snapshot(testCode)
		return s != nil && s.PlayedCounts["guest-ann-0000"] == 0 && s.PlayedCounts["guest-bob-0000"] == 1
	})
}

func TestBanKicksAndBlocksRejoin(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	troll := e.join("troll", "")
	troll.send(TypeAddSong, AddSongPayload{Song: song("t1")}, "")
	h.expectQueue("t1", hasTitles("Song t1"))
	h.send(TypeHostBanGuest, BanPayload{PublicID: troll.publicID}, "")
	troll.expectError(CodeBanned)
	troll.expectClose(CloseBanned)
	h.expectQueue("songs removed", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 0 })

	again := e.dialRaw("troll")
	again.send(TypeJoinRoom, JoinPayload{GuestID: "guest-troll-0000"}, "")
	again.expectError(CodeBanned)
	again.expectClose(CloseBanned)

	h.send(TypeHostBanGuest, BanPayload{PublicID: h.publicID}, "")
	h.expectError(CodeInvalidMessage) // can't ban yourself
}

func TestCloseRoom(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	g := e.join("ann", "")
	h.send(TypeHostCloseRoom, struct{}{}, "")
	var rc RoomClosedPayload
	g.expectPayload(TypeRoomClosed, &rc)
	if rc.Reason != ReasonClosedByHost {
		t.Errorf("reason = %q", rc.Reason)
	}
	g.expectClose(CloseRoomClosed)
	h.expectClose(CloseRoomClosed)
	eventually(t, "room unloaded and deleted", func() bool { return e.hub.ActiveRooms() == 0 && e.store.snapshot(testCode) == nil })

	resp, err := http.Get(e.srv.URL + "/?room=" + testCode)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("status after close = %d", resp.StatusCode)
	}
}

func TestRoomExpiresWhileLoaded(t *testing.T) {
	e := newEnv(t, func(o *Options) { o.RoomTTL = 200 * time.Millisecond })
	g := e.join("ann", "") // join touches: expires in 200ms
	var rc RoomClosedPayload
	g.expectPayload(TypeRoomClosed, &rc)
	if rc.Reason != ReasonExpired {
		t.Errorf("reason = %q", rc.Reason)
	}
	g.expectClose(CloseRoomClosed)
}

func TestProtocolErrors(t *testing.T) {
	e := newEnv(t)
	c := e.dialRaw("x")
	c.send(TypeAddSong, AddSongPayload{Song: song("s")}, "")
	c.expectError(CodeNotJoined)
	c.expectClose(CloseProtocolError)

	bad := e.dialRaw("y")
	bad.send(TypeJoinRoom, JoinPayload{GuestID: "short"}, "")
	bad.expectError(CodeInvalidMessage)
	bad.expectClose(CloseProtocolError)

	g := e.join("ann", "")
	_ = g.conn.WriteMessage(websocket.TextMessage, []byte("not json"))
	g.expectError(CodeInvalidMessage)
	g.send("dance", struct{}{}, "")
	g.expectError(CodeInvalidMessage)
	g.send(TypeAddSong, nil, "")
	g.expectError(CodeInvalidMessage)
	g.send(TypeJoinRoom, JoinPayload{GuestID: "guest-ann-0000"}, "")
	g.expectError(CodeAlreadyJoined)
}

func TestMessageRateLimit(t *testing.T) {
	e := newEnv(t)
	g := e.join("ann", "")
	for i := 0; i < msgBurst+15; i++ {
		g.send(TypeToggleVote, ItemPayload{ItemID: "x"}, "")
	}
	g.expectError(room.CodeItemNotFound) // allowed ones are processed...
	// ...and the excess is rejected.
	g.expectMatch(TypeError, "rate_limited", func(m inMsg) bool { return strings.Contains(string(m.Payload), CodeRateLimited) })
}

func TestHandlerRejectsBadRequests(t *testing.T) {
	e := newEnv(t)
	for path, want := range map[string]int{"/?room=xx": 400, "/?room=ZZZZ": 404, "/?room=AB0D": 400} {
		resp, err := http.Get(e.srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != want {
			t.Errorf("%s: %d, want %d", path, resp.StatusCode, want)
		}
	}
	// Cross-origin browser connections are refused.
	hdr := http.Header{"Origin": {"https://evil.example.com"}}
	if _, resp, err := websocket.DefaultDialer.Dial(e.wsURL(), hdr); err == nil || resp == nil || resp.StatusCode != 403 {
		t.Errorf("cross-origin dial: err=%v resp=%v", err, resp)
	}
	// Same-origin is fine.
	hdr = http.Header{"Origin": {e.srv.URL}}
	conn, _, err := websocket.DefaultDialer.Dial(e.wsURL(), hdr)
	if err != nil {
		t.Fatalf("same-origin dial: %v", err)
	}
	conn.Close()
}

func TestAllowedOrigins(t *testing.T) {
	e := newEnv(t, func(o *Options) { o.AllowedOrigins = []string{"http://localhost:5173"} })
	if _, _, err := websocket.DefaultDialer.Dial(e.wsURL(), http.Header{"Origin": {"http://localhost:5173"}}); err != nil {
		t.Errorf("allowed origin rejected: %v", err)
	}
	if _, resp, err := websocket.DefaultDialer.Dial(e.wsURL(), http.Header{"Origin": {e.srv.URL}}); err == nil || resp.StatusCode != 403 {
		t.Errorf("origin outside the allow-list accepted")
	}
}

func TestIdleUnloadFlushesAndReloads(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	h.send(TypeAddSong, AddSongPayload{Song: song("keep")}, "")
	h.expectQueue("keep", hasTitles("Song keep"))
	_ = h.conn.Close()
	eventually(t, "room unloaded", func() bool { return e.hub.ActiveRooms() == 0 })
	if s := e.store.snapshot(testCode); s == nil || len(s.Queue) != 1 || s.Queue[0].Song.Title != "Song keep" {
		t.Fatalf("flushed state = %+v", s)
	}
	g := e.join("ann", "")
	g.expectQueue("reloaded", hasTitles("Song keep"))
}

func TestShutdownClosesWithGoingAway(t *testing.T) {
	e := newEnv(t)
	g := e.join("ann", "")
	g.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	g.expectQueue("s1", hasTitles("Song s1"))
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := e.hub.Shutdown(ctx); err != nil {
		t.Fatal(err)
	}
	g.expectClose(websocket.CloseGoingAway)
	if s := e.store.snapshot(testCode); s == nil || len(s.Queue) != 1 {
		t.Fatalf("not flushed: %+v", s)
	}
}

func TestSanitizeNickname(t *testing.T) {
	cases := map[string]string{
		"  Ann  ":               "Ann",
		"a\x00b\nc":             "abc",
		"two   spaces":          "two spaces",
		strings.Repeat("x", 40): strings.Repeat("x", 24),
		"ñandú 🎵 " + strings.Repeat("é", 30): "ñandú 🎵 " + strings.Repeat("é", 16), // 24 runes, not bytes
		"Ho\u200bst":      "Host", // zero-width space
		"\u202eNNA":       "NNA",  // right-to-left override
		"a\u2066b\ufeffc": "abc",  // isolate + BOM
	}
	for in, want := range cases {
		if got := sanitizeNickname(in); got != want {
			t.Errorf("sanitizeNickname(%q) = %q, want %q", in, got, want)
		}
	}
}

// ---- Phase 7: host queue control ----

func TestHostMoveAndUnpinBroadcast(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	a, b := e.join("ann", ""), e.join("bob", "")
	a.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	h.expectQueue("s1", hasTitles("Song s1")) // two connections: make the add order deterministic
	b.send(TypeAddSong, AddSongPayload{Song: song("s2")}, "")
	q := h.expectQueue("s1,s2", hasTitles("Song s1,Song s2"))
	// bob votes s1 too: s1 has 2 votes, s2 has 1.
	b.send(TypeToggleVote, ItemPayload{ItemID: q.Queue[0].ID}, "")
	h.expectQueue("s1 has 2 votes", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 2 && q.Queue[0].Votes == 2 })

	// Host drags s2 (1 vote) above s1 (2 votes): it's pinned at slot 0 for everyone.
	h.send(TypeHostMoveSong, MovePayload{ItemID: q.Queue[1].ID, ToIndex: 0}, "")
	got := a.expectQueue("s2 pinned first", hasTitles("Song s2,Song s1"))
	if !got.Queue[0].Pinned || got.Queue[1].Pinned {
		t.Fatalf("pinned flags: %+v", got.Queue)
	}
	// More votes for s1 don't move the pin.
	a.send(TypeToggleVote, ItemPayload{ItemID: got.Queue[1].ID}, "") // ann already voted s1 (adder) -> unvote
	a.send(TypeToggleVote, ItemPayload{ItemID: got.Queue[1].ID}, "") // vote again
	a.expectNo(TypeError, 100*time.Millisecond)
	if q := h.expectQueue("still pinned", func(q QueueUpdatedPayload) bool { return q.Queue[0].Song.Title == "Song s2" }); !q.Queue[0].Pinned {
		t.Fatal("pin lost")
	}

	// Unpin: back to vote order.
	h.send(TypeHostUnpinSong, ItemPayload{ItemID: got.Queue[0].ID}, "")
	b.expectQueue("vote order restored", func(q QueueUpdatedPayload) bool {
		return titles(q) == "Song s1,Song s2" && !q.Queue[0].Pinned && !q.Queue[1].Pinned
	})

	h.send(TypeHostMoveSong, MovePayload{ItemID: "nope", ToIndex: 0}, "m1")
	if p := h.expectError(room.CodeItemNotFound); p.RequestID != "m1" {
		t.Errorf("requestId = %q", p.RequestID)
	}
	h.send(TypeHostMoveSong, nil, "")
	h.expectError(CodeInvalidMessage)
}

func TestSongLimitDefaultUnlimitedAndLive(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	g := e.join("ann", "")
	var q QueueUpdatedPayload
	g.expectPayload(TypeQueueUpdated, &q)
	if q.SongLimit != 0 {
		t.Fatalf("default limit = %d, want 0 (unlimited)", q.SongLimit)
	}
	for i := 1; i <= 5; i++ {
		g.send(TypeAddSong, AddSongPayload{Song: song(fmt.Sprintf("g%d", i))}, "")
	}
	g.expectQueue("5 songs, no cap", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 5 })

	h.send(TypeHostSongLimit, SongLimitPayload{Limit: 2}, "")
	g.expectQueue("limit 2, songs kept", func(q QueueUpdatedPayload) bool { return q.SongLimit == 2 && len(q.Queue) == 5 })
	g.send(TypeAddSong, AddSongPayload{Song: song("g6")}, "over")
	if p := g.expectError(room.CodeCapReached); p.RequestID != "over" || !strings.Contains(p.Message, "2") {
		t.Fatalf("cap error = %+v", p)
	}
	h.send(TypeAddSong, AddSongPayload{Song: song("h1")}, "") // host exempt
	h.expectQueue("host added", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 6 })

	h.send(TypeHostSongLimit, SongLimitPayload{Limit: 4}, "bad")
	if p := h.expectError(CodeInvalidMessage); p.RequestID != "bad" {
		t.Errorf("requestId = %q", p.RequestID)
	}
	h.send(TypeHostSongLimit, SongLimitPayload{Limit: 0}, "")
	g.expectQueue("unlimited again", func(q QueueUpdatedPayload) bool { return q.SongLimit == 0 })
	g.send(TypeAddSong, AddSongPayload{Song: song("g6")}, "")
	g.expectQueue("g6 added", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 7 })
	eventually(t, "limit persisted", func() bool { s := e.store.snapshot(testCode); return s != nil && s.SongLimit == 0 && len(s.Queue) == 7 })
}

func TestHostPickFlagInDTO(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	g := e.join("ann", "")
	h.send(TypeAddSong, AddSongPayload{Song: song("pick")}, "")
	g.send(TypeAddSong, AddSongPayload{Song: song("mine")}, "")
	q := g.expectQueue("both", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 2 })
	by := map[string]bool{}
	for _, it := range q.Queue {
		by[it.Song.Title] = it.ByHost
	}
	if !by["Song pick"] || by["Song mine"] {
		t.Fatalf("byHost = %v", by)
	}
}

// ---- Phase 8: catalog, autoplay buffer, sessions ----

type fakeCatalog map[string]room.Song

func (c fakeCatalog) Lookup(id string) (room.Song, bool) { s, ok := c[id]; return s, ok }

func TestCatalogEnforcedWithServerMetadata(t *testing.T) {
	known := song("known")
	known.Title, known.Kind = "Trusted Title", room.KindVideo
	e := newEnv(t, func(o *Options) { o.Catalog = fakeCatalog{known.VideoID: known} })
	g := e.join("ann", "")
	g.send(TypeAddSong, AddSongPayload{Song: song("random")}, "r1")
	if p := g.expectError(room.CodeInvalidSong); p.RequestID != "r1" || !strings.Contains(p.Message, "search") {
		t.Fatalf("not-in-catalog error = %+v", p)
	}
	spoofed := song("known")
	spoofed.Title, spoofed.DurationSeconds = "SPOOFED", 1
	g.send(TypeAddSong, AddSongPayload{Song: spoofed}, "")
	q := g.expectQueue("catalog song added", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 1 })
	if it := q.Queue[0]; it.Song.Title != "Trusted Title" || it.Song.Kind != room.KindVideo || it.Song.DurationSeconds != 180 {
		t.Fatalf("server metadata not used: %+v", it.Song)
	}
	h := e.host() // the host is held to the catalog too
	h.send(TypeAddSong, AddSongPayload{Song: song("random")}, "")
	h.expectError(room.CodeInvalidSong)
}

func radioSongs(prefix string, n int) []room.Song {
	out := make([]room.Song, n)
	for i := range out {
		out[i] = song(fmt.Sprintf("%s%02d", prefix, i))
	}
	return out
}

func TestAutoplayTopsUpToTarget(t *testing.T) {
	e := newEnv(t)
	e.radio.songs = radioSongs("r", 15)
	h := e.host()
	h.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	// Seeded by the queued request (nothing played yet): fills to 10 without starting playback.
	q := h.expectQueue("topped up to 10", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 10 })
	if q.Queue[0].Song.Title != "Song s1" || q.Queue[0].IsAutoplay {
		t.Fatalf("real request must stay first: %s", titles(q))
	}
	h.expectNo(TypeNowPlaying, 150*time.Millisecond) // party not started: no auto-advance
	h.send(TypeHostPopNext, CurrentItemPayload{}, "")
	h.expectQueue("refilled to 10 after a pop", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 10 })
}

func TestExhaustedSeedIsNotRequeried(t *testing.T) {
	e := newEnv(t, func(o *Options) { o.RefillBackoff = time.Millisecond })
	e.radio.songs = radioSongs("r", 3) // fewer than the target, and the same every time
	h := e.host()
	h.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	h.expectQueue("3 autoplay added", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 4 })
	eventually(t, "second radio call finds nothing new", func() bool { return len(e.radio.seedList()) == 2 })
	for i := 0; i < 10; i++ {
		h.send(TypeHostPause, struct{}{}, "")
		h.send(TypeHostResume, struct{}{}, "")
	}
	time.Sleep(100 * time.Millisecond)
	if n := len(e.radio.seedList()); n != 2 {
		t.Fatalf("radio called %d times for an exhausted seed, want 2", n)
	}
}

type memSessions struct {
	*memStore
	created int
}

func (m *memSessions) FindActive(context.Context) (*room.Room, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var best *room.Room
	for _, rm := range m.rooms {
		if rm.ExpiresAt.After(time.Now()) && (best == nil || rm.CreatedAt.After(best.CreatedAt)) {
			best = rm
		}
	}
	if best == nil {
		return nil, room.ErrNotFound
	}
	return best.Clone(), nil
}

func (m *memSessions) Create(context.Context) (*room.Room, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.created++
	token := room.NewHostToken()
	now := time.Now().UTC()
	rm := &room.Room{RoomCode: fmt.Sprintf("NEW%d", m.created), HostTokenHash: room.HashToken(token), CreatedAt: now, ExpiresAt: now.Add(time.Hour)}
	normalize(rm)
	m.rooms[rm.RoomCode] = rm
	return rm.Clone(), token, nil
}

func (m *memSessions) SetHostTokenHash(_ context.Context, code, hash string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	rm, ok := m.rooms[code]
	if !ok {
		return room.ErrNotFound
	}
	rm.HostTokenHash = hash
	return nil
}

func TestClaimHostRotatesTokenThroughLoadedRoom(t *testing.T) {
	e := newEnv(t)
	ss := &memSessions{memStore: e.store}
	sessions := NewSessions(e.hub, ss)
	ctx := context.Background()

	code, err := sessions.ActiveCode(ctx)
	if err != nil || code != testCode {
		t.Fatalf("active = %q %v", code, err)
	}
	h := e.host() // room is loaded; the actor holds the hash in memory
	code, token, err := sessions.ClaimHost(ctx)
	if err != nil || code != testCode || token == e.token {
		t.Fatalf("claim = %q %q %v", code, token, err)
	}
	// The already-connected host keeps working; new joins need the new token.
	h.send(TypeHostPause, struct{}{}, "")
	h.expectNo(TypeError, 100*time.Millisecond)
	old := e.dialRaw("old")
	old.send(TypeJoinRoom, JoinPayload{GuestID: "guest-old-0000", HostToken: e.token}, "")
	old.expectError(CodeInvalidHostToken)
	fresh := e.join("fresh", token)
	if fresh.publicID == "" {
		t.Fatal("new token rejected")
	}
	eventually(t, "rotated hash persisted by the actor", func() bool {
		s := e.store.snapshot(testCode)
		return s != nil && room.VerifyToken(token, s.HostTokenHash)
	})

	// Not loaded: rotation goes straight to the store.
	_ = h.conn.Close()
	_ = fresh.conn.Close()
	eventually(t, "room unloaded", func() bool { return e.hub.ActiveRooms() == 0 })
	_, token2, err := sessions.ClaimHost(ctx)
	if err != nil || !room.VerifyToken(token2, e.store.snapshot(testCode).HostTokenHash) {
		t.Fatalf("unloaded rotation failed: %v", err)
	}

	// No active party: ClaimHost creates one.
	_ = e.store.Delete(ctx, testCode)
	code, _, err = sessions.ClaimHost(ctx)
	if err != nil || code != "NEW1" {
		t.Fatalf("create on claim = %q %v", code, err)
	}
}

func TestPlaybackTimeline(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	g := e.join("ann", "")
	h.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	h.expectQueue("s1", hasTitles("Song s1"))
	h.send(TypeHostPopNext, CurrentItemPayload{}, "")
	np := g.expectNowPlaying("s1 starts at 0", func(p NowPlayingPayload) bool { return p.Item != nil })
	if np.PositionMs > 500 || np.Paused || np.ServerTime == 0 {
		t.Fatalf("new song timeline = %+v", np)
	}
	id := np.Item.ID

	// Host reports a seek to 30s: guests get the new anchor.
	h.send(TypeHostPlayback, PlaybackPayload{ItemID: id, State: "playing", PositionMs: 30000}, "")
	np = g.expectNowPlaying("anchor 30s", func(p NowPlayingPayload) bool { return p.PositionMs >= 30000 })
	if np.PositionMs > 31000 || np.Paused {
		t.Fatalf("anchor = %+v", np)
	}
	// A heartbeat matching the prediction is not rebroadcast.
	time.Sleep(100 * time.Millisecond)
	h.send(TypeHostPlayback, PlaybackPayload{ItemID: id, State: "playing", PositionMs: 30100}, "")
	g.expectNo(TypeNowPlaying, 200*time.Millisecond)

	// Pause freezes the position.
	h.send(TypeHostPlayback, PlaybackPayload{ItemID: id, State: "paused", PositionMs: 31000}, "")
	np = g.expectNowPlaying("paused", func(p NowPlayingPayload) bool { return p.Paused })
	if np.PositionMs != 31000 {
		t.Fatalf("paused position = %d", np.PositionMs)
	}
	time.Sleep(150 * time.Millisecond)
	late := e.join("bob", "") // a late joiner sees the frozen position
	var snap NowPlayingPayload
	late.expectPayload(TypeNowPlaying, &snap)
	if !snap.Paused || snap.PositionMs != 31000 {
		t.Fatalf("late joiner snapshot = %+v", snap)
	}

	// host_resume (old message) keeps the position and resumes the clock.
	h.send(TypeHostResume, struct{}{}, "")
	np = g.expectNowPlaying("resumed", func(p NowPlayingPayload) bool { return !p.Paused })
	if np.PositionMs < 31000 || np.PositionMs > 31500 {
		t.Fatalf("resumed position = %d", np.PositionMs)
	}

	// Stale reports (another item) resync the host only; guests can't send it.
	h.send(TypeHostPlayback, PlaybackPayload{ItemID: "old", State: "playing", PositionMs: 5}, "")
	h.expectNowPlaying("host resync", func(p NowPlayingPayload) bool { return p.Item != nil && p.Item.ID == id })
	g.expectNo(TypeNowPlaying, 150*time.Millisecond)
	g.send(TypeHostPlayback, PlaybackPayload{ItemID: id, State: "paused"}, "")
	g.expectError(CodeNotHost)
}

// ---- Phase 9: roles, permissions, roster, restart, clear, videos, import ----

func (e *env) promote(h *wsc, target *wsc) {
	e.t.Helper()
	h.send(TypeHostSetMod, SetModPayload{PublicID: target.publicID, Moderator: true}, "")
	var rp RolePayload
	target.expectPayload(TypeRoleUpdated, &rp)
	if rp.Role != RoleModerator {
		e.t.Fatalf("role = %q", rp.Role)
	}
}

func TestPermissionMatrix(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	mod := e.join("mod", "")
	g := e.join("guest", "")
	e.promote(h, mod)

	hostOnly := map[string]any{
		TypeHostCloseRoom: struct{}{}, TypeHostSetMod: SetModPayload{PublicID: g.publicID, Moderator: true},
		TypeHostClearQueue: struct{}{}, TypeHostVideos: VideosPayload{Accept: false}, TypeHostImport: ImportPayload{URL: "PL1234567890abc"},
	}
	for typ, payload := range hostOnly {
		mod.send(typ, payload, "m-"+typ)
		if p := mod.expectError(CodeNotAllowed); p.RequestID != "m-"+typ {
			t.Errorf("%s: requestId %q", typ, p.RequestID)
		}
		g.send(typ, payload, "")
		g.expectError(CodeNotHost)
	}
	// Player messages belong to the host's player alone.
	for typ, payload := range map[string]any{TypeHostPopNext: CurrentItemPayload{}, TypeSongError: SongErrorPayload{}, TypeHostPlayback: PlaybackPayload{}} {
		mod.send(typ, payload, "")
		mod.expectError(CodeNotHost)
		g.send(typ, payload, "")
		g.expectError(CodeNotHost)
	}
	// Moderator-allowed actions go through (no permission error).
	mod.send(TypeHostLockQueue, LockPayload{Locked: true}, "")
	g.expectQueue("locked by moderator", func(q QueueUpdatedPayload) bool { return q.Locked })
	mod.send(TypeHostSongLimit, SongLimitPayload{Limit: 2}, "")
	g.expectQueue("limit by moderator", func(q QueueUpdatedPayload) bool { return q.SongLimit == 2 })
	g.send(TypeHostLockQueue, LockPayload{Locked: false}, "")
	g.expectError(CodeNotHost)
	// Moderators are exempt from the lock, like the host.
	mod.send(TypeAddSong, AddSongPayload{Song: song("modsong")}, "")
	g.expectQueue("mod added while locked", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 1 && !q.Queue[0].ByHost })
}

func TestRosterAndRoleUpdates(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	a := e.join("ann", "")
	var roster RosterPayload
	a.expectPayload(TypeRoster, &roster) // her own join
	tab2 := e.dialRaw("ann2")            // same person, second tab
	tab2.send(TypeJoinRoom, JoinPayload{GuestID: "guest-ann-0000", Nickname: "ann"}, "")
	tab2.expect(TypeJoined)
	m := h.expectMatch(TypeRoster, "host + ann (merged tabs)", func(m inMsg) bool {
		var p RosterPayload
		_ = json.Unmarshal(m.Payload, &p)
		return len(p.Users) == 2
	})
	_ = json.Unmarshal(m.Payload, &roster)
	if roster.Users[0].Role != RoleHost || roster.Users[1].Nickname != "ann" || roster.Users[1].Role != RoleGuest {
		t.Fatalf("roster = %+v", roster.Users)
	}
	if strings.Contains(string(m.raw), "guest-ann") {
		t.Fatal("roster leaks raw guest IDs")
	}

	// Promotion reaches both of ann's tabs and the roster.
	h.send(TypeHostSetMod, SetModPayload{PublicID: a.publicID, Moderator: true}, "")
	for _, c := range []*wsc{a, tab2} {
		var rp RolePayload
		c.expectPayload(TypeRoleUpdated, &rp)
		if rp.Role != RoleModerator {
			t.Fatalf("%s role = %q", c.name, rp.Role)
		}
	}
	h.expectMatch(TypeRoster, "ann is mod", func(m inMsg) bool { return strings.Contains(string(m.Payload), `"role":"moderator"`) })
	// A reconnect keeps the role (it belongs to the person, not the connection).
	_ = tab2.conn.Close()
	again := e.join("ann", "")
	var jp JoinedPayload
	_ = json.Unmarshal(again.joinedRaw, &jp)
	if jp.Role != RoleModerator {
		t.Fatalf("rejoin role = %q", jp.Role)
	}
	// Revoke.
	h.send(TypeHostSetMod, SetModPayload{PublicID: a.publicID, Moderator: false}, "")
	var rp RolePayload
	a.expectPayload(TypeRoleUpdated, &rp)
	if rp.Role != RoleGuest {
		t.Fatalf("revoked role = %q", rp.Role)
	}
	h.send(TypeHostSetMod, SetModPayload{PublicID: h.publicID, Moderator: true}, "")
	h.expectError(CodeInvalidMessage) // the host can't be a moderator
}

func TestModeratorBanGuard(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	m1, m2, g := e.join("m1", ""), e.join("m2", ""), e.join("g", "")
	e.promote(h, m1)
	e.promote(h, m2)
	m1.send(TypeHostBanGuest, BanPayload{PublicID: m2.publicID}, "")
	m1.expectError(CodeNotAllowed)
	m1.send(TypeHostBanGuest, BanPayload{PublicID: h.publicID}, "")
	m1.expectError(CodeInvalidMessage)
	m1.send(TypeHostBanGuest, BanPayload{PublicID: g.publicID}, "")
	g.expectError(CodeBanned)
	// The host can ban a moderator, which also removes the role.
	h.send(TypeHostBanGuest, BanPayload{PublicID: m2.publicID}, "")
	m2.expectError(CodeBanned)
	eventually(t, "m2 demoted", func() bool { s := e.store.snapshot(testCode); return s != nil && !s.IsModerator(m2.publicID) })
}

func TestRestartClearAndVideos(t *testing.T) {
	e := newEnv(t, func(o *Options) { o.RefillBackoff = time.Millisecond })
	e.radio.songs = radioSongs("r", 15)
	h := e.host()
	mod := e.join("mod", "")
	e.promote(h, mod)
	h.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	h.expectQueue("buffer", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 10 })
	h.send(TypeHostPopNext, CurrentItemPayload{}, "")
	np := mod.expectNowPlaying("s1 playing", func(p NowPlayingPayload) bool { return p.Item != nil })
	h.send(TypeHostPlayback, PlaybackPayload{ItemID: np.Item.ID, State: "playing", PositionMs: 90000}, "")
	mod.expectNowPlaying("at 90s", func(p NowPlayingPayload) bool { return p.PositionMs >= 90000 })

	// Restart (moderator allowed): back to 0 for everyone.
	mod.send(TypeHostRestart, CurrentItemPayload{CurrentItemID: np.Item.ID}, "")
	h.expectNowPlaying("restarted", func(p NowPlayingPayload) bool { return p.PositionMs < 1000 && p.Item != nil && p.Item.ID == np.Item.ID })

	// Clear queue (host only): empty, and autoplay holds until the next song.
	h.send(TypeHostClearQueue, struct{}{}, "")
	h.expectQueue("cleared", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 0 })
	h.expectNo(TypeQueueUpdated, 200*time.Millisecond)
	h.send(TypeHostSkip, CurrentItemPayload{CurrentItemID: np.Item.ID}, "")
	h.expectQueue("autoplay back after the next song", func(q QueueUpdatedPayload) bool { return len(q.Queue) > 0 })

	// Videos off (host only).
	h.send(TypeHostVideos, VideosPayload{Accept: false}, "")
	mod.expectQueue("videos off", func(q QueueUpdatedPayload) bool { return !q.AcceptVideos })
	v := song("vid")
	v.Kind = room.KindVideo
	mod.send(TypeAddSong, AddSongPayload{Song: v}, "v1")
	if p := mod.expectError(room.CodeVideosDisabled); p.RequestID != "v1" {
		t.Errorf("requestId = %q", p.RequestID)
	}
}

type fakeImporter struct {
	title string
	songs []room.Song
	total int
	err   error
}

func (f fakeImporter) Playlist(context.Context, string, int) (string, []room.Song, int, error) {
	return f.title, f.songs, f.total, f.err
}

func (f fakeImporter) Mix(_ context.Context, videoID string, _ int) (string, []room.Song, int, error) {
	if f.err != nil {
		return "", nil, 0, f.err
	}
	return "Mix – " + videoID, f.songs, f.total, nil
}

type publicErr struct{ msg string }

func (p publicErr) Error() string         { return p.msg }
func (p publicErr) PublicMessage() string { return p.msg }

func TestImportPlaylist(t *testing.T) {
	songs := radioSongs("p", 5)
	e := newEnv(t, func(o *Options) { o.Importer = fakeImporter{title: "Party Hits", songs: songs, total: 8} })
	h := e.host()
	g := e.join("g", "")
	h.send(TypeHostImport, ImportPayload{URL: "https://music.youtube.com/playlist?list=PL1234567890abcdef"}, "")
	hq := h.expectQueue("host view", func(q QueueUpdatedPayload) bool { return len(q.Queue) >= 5 })
	if it := hq.Queue[0]; !it.Imported || it.Votes != 0 {
		t.Fatalf("host view of an import: %+v", it)
	}
	var done ImportDonePayload
	h.expectPayload(TypeImportDone, &done)
	if done.Title != "Party Hits" || done.Added != 5 || done.Skipped != 3 {
		t.Fatalf("import summary = %+v", done)
	}
	q := g.expectQueue("imported", func(q QueueUpdatedPayload) bool { return len(q.Queue) >= 5 })
	if !q.Queue[0].ByHost || q.Queue[0].Song.Title != "Song p00" {
		t.Fatalf("imported order / host pick: %+v", q.Queue[0])
	}
	// Imports start at 0 votes; everyone can vote for them, the importer (host) included.
	if it := q.Queue[0]; !it.Imported || it.Votes != 0 {
		t.Fatalf("guest view of an import: %+v", it)
	}
	h.send(TypeToggleVote, ItemPayload{ItemID: hq.Queue[4].ID}, "")
	hq = h.expectQueue("host vote", func(q QueueUpdatedPayload) bool { return len(q.Queue) > 0 && q.Queue[0].Votes == 1 })
	if hq.Queue[0].Song.Title != "Song p04" || !hq.Queue[0].VotedByMe {
		t.Fatalf("the host's vote lifts their own import: %+v", hq.Queue[0])
	}
	g.send(TypeToggleVote, ItemPayload{ItemID: hq.Queue[0].ID}, "")
	q = g.expectQueue("guest vote", func(q QueueUpdatedPayload) bool { return len(q.Queue) > 0 && q.Queue[0].Votes == 2 })
	if q.Queue[0].Song.Title != "Song p04" || !q.Queue[0].VotedByMe {
		t.Fatalf("guest vote adds up: %+v", q.Queue[0])
	}
	h.send(TypeHostImport, ImportPayload{URL: "https://example.com/nope"}, "bad")
	if p := h.expectError(CodeInvalidPlaylist); p.RequestID != "bad" {
		t.Errorf("requestId = %q", p.RequestID)
	}

	e2 := newEnv(t, func(o *Options) { o.Importer = fakeImporter{err: publicErr{"Playlist not found or not public"}} })
	h2 := e2.host()
	h2.send(TypeHostImport, ImportPayload{URL: "PL1234567890abcdef"}, "")
	if p := h2.expectError(CodeImportFailed); !strings.Contains(p.Message, "not public") {
		t.Fatalf("import error = %+v", p)
	}
}

func TestParseImportTarget(t *testing.T) {
	type want struct{ kind, id string }
	good := map[string]want{
		"https://music.youtube.com/playlist?list=PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i": {ImportPlaylist, "PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i"},
		"https://www.youtube.com/watch?v=abc&list=PLabcdefghij":                      {ImportPlaylist, "PLabcdefghij"},
		"https://music.youtube.com/watch?v=8wO83R4vsXk&list=PLabcdefghij":            {ImportPlaylist, "PLabcdefghij"},
		"https://music.youtube.com/browse/VLPLabcdefghij":                            {ImportPlaylist, "PLabcdefghij"},
		"  PLabcdefghij  ": {ImportPlaylist, "PLabcdefghij"},
		"VLPLabcdefghij":   {ImportPlaylist, "PLabcdefghij"},
		// Song links: the mix of that song.
		"https://music.youtube.com/watch?v=8wO83R4vsXk":                        {ImportMix, "8wO83R4vsXk"},
		"https://music.youtube.com/watch?v=8wO83R4vsXk&list=RDAMVM8wO83R4vsXk": {ImportMix, "8wO83R4vsXk"},
		"https://www.youtube.com/watch?v=8wO83R4vsXk&si=abc":                   {ImportMix, "8wO83R4vsXk"},
		"https://youtu.be/8wO83R4vsXk?si=x":                                    {ImportMix, "8wO83R4vsXk"},
	}
	for in, w := range good {
		if kind, id, ok := ParseImportTarget(in); !ok || kind != w.kind || id != w.id {
			t.Errorf("ParseImportTarget(%q) = %q %q %v, want %v", in, kind, id, ok, w)
		}
	}
	for _, bad := range []string{"", "short", "https://evil.example.com/playlist?list=PLabcdefghij", "https://music.youtube.com/watch?v=abc", "https://music.youtube.com/explore", "has spaces here!"} {
		if _, _, ok := ParseImportTarget(bad); ok {
			t.Errorf("ParseImportTarget(%q) accepted", bad)
		}
	}
}

// --- Phase 11: personalized autoplay, mix import, co-host ---------------------------------------

type fakeForYou struct {
	mu       sync.Mutex
	songs    []room.Song
	err      error
	calls    int
	excludes [][]string
	videos   []bool
	styles   []string
}

func (f *fakeForYou) ForYou(_ context.Context, _ int, exclude []string, allowVideos bool, style string) ([]room.Song, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	f.styles = append(f.styles, style)
	f.excludes = append(f.excludes, exclude)
	f.videos = append(f.videos, allowVideos)
	return f.songs, f.err
}

func (f *fakeForYou) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

type codeErr string

func (c codeErr) Error() string     { return string(c) }
func (c codeErr) ErrorCode() string { return string(c) }

// startPlaying: the host adds s1 and starts it. Returns the host and the playing item's ID.
func startPlaying(t *testing.T, e *env) (*wsc, string) {
	t.Helper()
	h := e.host()
	h.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	h.expectQueue("s1", hasTitles("Song s1"))
	h.send(TypeHostPopNext, CurrentItemPayload{}, "")
	np := h.expectNowPlaying("s1", func(p NowPlayingPayload) bool { return p.Item != nil })
	return h, np.Item.ID
}

func TestAutoplayPrefersForYou(t *testing.T) {
	fy := &fakeForYou{songs: []room.Song{song("f1"), song("f2")}}
	e := newEnv(t, func(o *Options) { o.ForYou = fy; o.AutoplayTarget = 3 })
	e.radio.songs = []room.Song{song("r1"), song("r2")}
	h := e.host()
	h.expectQueue("for-you autoplay", func(q QueueUpdatedPayload) bool { return titles(q) == "Song f1,Song f2" })
	// A real request still comes first; autoplay keeps coming from the account, not song radio.
	h.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	q := h.expectQueue("request first", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 3 })
	if titles(q) != "Song s1,Song f1,Song f2" || !q.Queue[1].IsAutoplay {
		t.Fatalf("queue = %s", titles(q))
	}
	if len(e.radio.seedList()) != 0 {
		t.Fatalf("song radio used while the account is connected: %v", e.radio.seedList())
	}
}

func TestAutoplayFallsBackToRadio(t *testing.T) {
	cases := map[string]*fakeForYou{
		"not connected": {err: codeErr("not_connected")},
		"error":         {err: errors.New("youtube down")},
		"nothing new":   {songs: nil},
	}
	for name, fy := range cases {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t, func(o *Options) { o.ForYou = fy; o.AutoplayTarget = 2 })
			e.radio.songs = []room.Song{song("r1"), song("r2")}
			h, _ := startPlaying(t, e)
			q := h.expectQueue("radio fallback", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 2 })
			if titles(q) != "Song r1,Song r2" {
				t.Fatalf("queue = %s", titles(q))
			}
			if fy.count() == 0 {
				t.Fatal("ForYou never asked")
			}
		})
	}
	// "not connected" is remembered: later refills go straight to radio.
	fy := &fakeForYou{err: codeErr("not_connected")}
	e := newEnv(t, func(o *Options) { o.ForYou = fy; o.AutoplayTarget = 1 })
	e.radio.songs = radioSongs("r", 6)
	h, current := startPlaying(t, e)
	h.expectQueue("first refill", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 1 })
	h.send(TypeHostPopNext, CurrentItemPayload{CurrentItemID: current}, "")
	eventually(t, "second radio refill", func() bool { return len(e.radio.seedList()) >= 2 })
	if fy.count() != 1 {
		t.Fatalf("ForYou asked %d times after not_connected", fy.count())
	}
}

func TestImportMixFromSongLink(t *testing.T) {
	songs := radioSongs("m", 4)
	e := newEnv(t, func(o *Options) { o.Importer = fakeImporter{songs: songs, total: 6} })
	h := e.host()
	h.send(TypeHostImport, ImportPayload{URL: "https://music.youtube.com/watch?v=8wO83R4vsXk"}, "")
	q := h.expectQueue("mix imported", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 4 })
	var done ImportDonePayload
	h.expectPayload(TypeImportDone, &done)
	if done.Title != "Mix – 8wO83R4vsXk" || done.Added != 4 || done.Skipped != 2 {
		t.Fatalf("summary = %+v", done)
	}
	if it := q.Queue[0]; !it.Imported || it.Votes != 0 {
		t.Fatalf("mix tracks import like playlists (0 votes): %+v", it)
	}
}

func TestCohostNickname(t *testing.T) {
	e := newEnv(t, func(o *Options) { o.CohostNickname = "SecretName" })
	h := e.host()
	g := e.join("guest", "")
	co := e.dialRaw("co")
	co.send(TypeJoinRoom, JoinPayload{GuestID: "guest-co-00000", Nickname: "  secretname "}, "")
	var jp JoinedPayload
	co.expectPayload(TypeJoined, &jp)
	co.publicID = jp.PublicID
	if jp.Role != RoleCohost {
		t.Fatalf("role = %q", jp.Role)
	}
	m := g.expectMatch(TypeRoster, "co-host in roster", func(m inMsg) bool { return strings.Contains(string(m.Payload), RoleCohost) })
	if strings.Contains(strings.ToLower(string(m.raw)), "secretname") {
		t.Fatal("the secret nickname is broadcast")
	}
	var roster RosterPayload
	_ = json.Unmarshal(m.Payload, &roster)
	if roster.Users[1].Role != RoleCohost || roster.Users[1].Nickname != CohostDisplayName {
		t.Fatalf("roster = %+v", roster.Users)
	}
	// Host powers (moderator ones and host-only ones), and exempt from the lock; songs are host picks.
	co.send(TypeHostLockQueue, LockPayload{Locked: true}, "")
	g.expectQueue("locked by co-host", func(q QueueUpdatedPayload) bool { return q.Locked })
	co.send(TypeAddSong, AddSongPayload{Song: song("co1")}, "")
	q := g.expectQueue("co-host song", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 1 })
	if !q.Queue[0].ByHost || q.Queue[0].AddedBy.Nickname != CohostDisplayName {
		t.Fatalf("co-host song = %+v", q.Queue[0])
	}
	co.send(TypeHostSetMod, SetModPayload{PublicID: g.publicID, Moderator: true}, "")
	var rp RolePayload
	g.expectPayload(TypeRoleUpdated, &rp)
	if rp.Role != RoleModerator {
		t.Fatalf("co-host promote: %q", rp.Role)
	}
	// A moderator can't ban the co-host; the co-host can't be made a moderator; no player messages.
	g.send(TypeHostBanGuest, BanPayload{PublicID: co.publicID}, "")
	g.expectError(CodeNotAllowed)
	h.send(TypeHostSetMod, SetModPayload{PublicID: co.publicID, Moderator: true}, "")
	h.expectError(CodeInvalidMessage)
	co.send(TypeHostPopNext, CurrentItemPayload{}, "")
	co.expectError(CodeNotHost)
	// Clear queue and end party work for the co-host.
	co.send(TypeHostClearQueue, struct{}{}, "")
	g.expectQueue("cleared by co-host", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 0 })
	co.send(TypeHostCloseRoom, struct{}{}, "")
	g.expect(TypeRoomClosed)
}

func TestCohostDisabledWhenUnset(t *testing.T) {
	e := newEnv(t)
	c := e.join("SecretName", "")
	var jp JoinedPayload
	_ = json.Unmarshal(c.joinedRaw, &jp)
	if jp.Role != RoleGuest {
		t.Fatalf("role = %q without COHOST_NICKNAME", jp.Role)
	}
}

// --- Phase 12: host like on the connected account ------------------------------------------------

type fakeAccount struct {
	mu        sync.Mutex
	liked     map[string]bool
	disliked  map[string]bool
	connected bool
	rates     []string
}

func (f *fakeAccount) Rating(_ context.Context, vid string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.connected {
		return RatingNone, codeErr("not_connected")
	}
	switch {
	case f.liked[vid]:
		return RatingLike, nil
	case f.disliked[vid]:
		return RatingDislike, nil
	}
	return RatingNone, nil
}

func (f *fakeAccount) Rate(_ context.Context, vid, rating string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.connected {
		return codeErr("not_connected")
	}
	if f.disliked == nil {
		f.disliked = map[string]bool{}
	}
	f.liked[vid], f.disliked[vid] = rating == RatingLike, rating == RatingDislike
	if rating == RatingDislike {
		f.rates = append(f.rates, vid+"=dislike")
	} else {
		f.rates = append(f.rates, fmt.Sprintf("%s=%v", vid, rating == RatingLike))
	}
	return nil
}

func TestHostLike(t *testing.T) {
	acct := &fakeAccount{connected: true, liked: map[string]bool{song("s1").VideoID: true}}
	e := newEnv(t, func(o *Options) { o.Account = acct; o.CohostNickname = "secret" })
	h, _ := startPlaying(t, e)
	var ls LikeStatusPayload
	h.expectPayload(TypeLikeStatus, &ls)
	if !ls.Available || !ls.Liked || ls.VideoID != song("s1").VideoID {
		t.Fatalf("status on new song = %+v", ls)
	}
	h.send(TypeHostLike, LikePayload{VideoID: song("s1").VideoID, Like: false}, "")
	h.expectPayload(TypeLikeStatus, &ls)
	if ls.Liked || !ls.Available {
		t.Fatalf("after unlike = %+v", ls)
	}
	// Only the /host tab: not a co-host, moderator or guest.
	g := e.join("guest", "")
	co := e.join("secret", "")
	for _, c := range []*wsc{g, co} {
		c.send(TypeHostLike, LikePayload{VideoID: song("s1").VideoID, Like: true}, "")
		c.expectError(CodeNotHost)
	}
	acct.mu.Lock()
	rates := strings.Join(acct.rates, ",")
	acct.mu.Unlock()
	if rates != song("s1").VideoID+"=false" {
		t.Fatalf("rates = %s", rates)
	}
}

func TestHostLikeUnavailableWithoutAccount(t *testing.T) {
	e := newEnv(t, func(o *Options) { o.Account = &fakeAccount{liked: map[string]bool{}} })
	h, _ := startPlaying(t, e)
	var ls LikeStatusPayload
	h.expectPayload(TypeLikeStatus, &ls)
	if ls.Available {
		t.Fatalf("no account -> unavailable: %+v", ls)
	}
}

func TestForYouFillsAFreshPartyWithoutASeed(t *testing.T) {
	fy := &fakeForYou{songs: []room.Song{song("f1"), song("f2")}}
	e := newEnv(t, func(o *Options) { o.ForYou = fy; o.AutoplayTarget = 2 })
	h := e.host() // nothing played, nothing requested
	q := h.expectQueue("for-you on an empty party", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 2 })
	if titles(q) != "Song f1,Song f2" || !q.Queue[0].IsAutoplay {
		t.Fatalf("queue = %s", titles(q))
	}
	if len(e.radio.seedList()) != 0 {
		t.Fatal("song radio needs a seed and must not be asked")
	}
}

func TestNoAccountStillWaitsForTheFirstSong(t *testing.T) {
	fy := &fakeForYou{err: codeErr("not_connected")}
	e := newEnv(t, func(o *Options) { o.ForYou = fy })
	e.radio.songs = []room.Song{song("r1")}
	h := e.host()
	h.expectNo(TypeQueueUpdated+"-never", 300*time.Millisecond)
	eventually(t, "ForYou asked once", func() bool { return fy.count() == 1 })
	if len(e.radio.seedList()) != 0 {
		t.Fatal("no seed: radio must wait for the first song")
	}
}

func TestHostPlayNow(t *testing.T) {
	e := newEnv(t, func(o *Options) { o.CohostNickname = "secret" })
	h, _ := startPlaying(t, e)
	g := e.join("guest", "")
	mod := e.join("mod", "")
	e.promote(h, mod)
	for _, s := range []string{"x1", "x2", "x3"} {
		g.send(TypeAddSong, AddSongPayload{Song: song(s)}, "")
	}
	q := h.expectQueue("3 queued", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 3 })
	// Moderators and guests can't; the host can, for any song in the queue.
	mod.send(TypeHostPlayNow, ItemPayload{ItemID: q.Queue[2].ID}, "")
	mod.expectError(CodeNotAllowed)
	g.send(TypeHostPlayNow, ItemPayload{ItemID: q.Queue[2].ID}, "")
	g.expectError(CodeNotHost)
	h.send(TypeHostPlayNow, ItemPayload{ItemID: q.Queue[2].ID}, "")
	g.expectQueue("2 left", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 2 })
	np := g.expectNowPlaying("played now", func(p NowPlayingPayload) bool { return p.Item != nil && p.Item.ID == q.Queue[2].ID })
	if np.PositionMs > 500 || np.Paused { // (a millisecond or two can pass before the reply is built)
		t.Fatalf("starts from 0, playing: %+v", np)
	}
	// The co-host has host powers.
	co := e.join("secret", "")
	q = co.expectQueue("snapshot", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 2 })
	co.send(TypeHostPlayNow, ItemPayload{ItemID: q.Queue[1].ID}, "")
	g.expectNowPlaying("co-host play now", func(p NowPlayingPayload) bool { return p.Item != nil && p.Item.ID == q.Queue[1].ID })
}

func TestHostLikeLoginExpired(t *testing.T) {
	acct := &expiredAccount{}
	e := newEnv(t, func(o *Options) { o.Account = acct })
	h, _ := startPlaying(t, e)
	var ls LikeStatusPayload
	h.expectPayload(TypeLikeStatus, &ls)
	if ls.Available || !ls.Expired {
		t.Fatalf("expired login on status: %+v", ls)
	}
	h.send(TypeHostLike, LikePayload{VideoID: song("s1").VideoID, Like: true}, "")
	h.expectPayload(TypeLikeStatus, &ls)
	if ls.Available || !ls.Expired {
		t.Fatalf("expired login on like: %+v", ls)
	}
}

type expiredAccount struct{}

func (expiredAccount) Rating(context.Context, string) (string, error) {
	return RatingNone, codeErr("login_expired")
}
func (expiredAccount) Rate(context.Context, string, string) error { return codeErr("login_expired") }

// --- autoplay: fresh picks, songs when videos are off, never stuck on one seed ---------------------

func TestForYouGetsExcludeListAndVideoSetting(t *testing.T) {
	fy := &fakeForYou{songs: []room.Song{song("f1")}}
	e := newEnv(t, func(o *Options) { o.ForYou = fy; o.AutoplayTarget = 3 })
	h := e.host()
	h.expectQueue("for-you pick", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 1 })
	h.send(TypeHostVideos, VideosPayload{Accept: false}, "")
	h.send(TypeAddSong, AddSongPayload{Song: song("s2")}, "")
	eventually(t, "for-you asked for songs only, without what's queued", func() bool {
		fy.mu.Lock()
		defer fy.mu.Unlock()
		for i, v := range fy.videos {
			if !v && slices.Contains(fy.excludes[i], song("f1").VideoID) && slices.Contains(fy.excludes[i], song("s2").VideoID) {
				return true
			}
		}
		return false
	})
}

func TestRadioTriesTheNextSeedWhenOneGivesNothing(t *testing.T) {
	// Videos off, queue cleared, current song skipped: the last song's radio gives nothing usable,
	// so autoplay must move on to an earlier song instead of going silent.
	e := newEnv(t, func(o *Options) { o.AutoplayTarget = 2; o.RefillBackoff = time.Hour })
	e.radio.bySeed = map[string][]room.Song{
		song("s1").VideoID: {song("a1"), song("a2")},
		song("s2").VideoID: {}, // nothing new from s2's radio
	}
	h := e.host()
	h.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	h.send(TypeHostPopNext, CurrentItemPayload{}, "")
	current := h.expectNowPlaying("s1", func(p NowPlayingPayload) bool { return p.Item != nil }).Item.ID
	h.expectQueue("autoplay from s1", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 2 })
	h.send(TypeHostClearQueue, struct{}{}, "")
	h.expectQueue("cleared", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 0 })
	h.send(TypeAddSong, AddSongPayload{Song: song("s2")}, "")
	h.send(TypeHostSkip, CurrentItemPayload{CurrentItemID: current}, "") // s2 plays; s1 is history
	e.radio.mu.Lock()
	e.radio.bySeed[song("s1").VideoID] = []room.Song{song("b1"), song("b2")}
	e.radio.mu.Unlock()
	q := h.expectQueue("filled from an earlier seed", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 2 })
	if titles(q) != "Song b1,Song b2" {
		t.Fatalf("queue = %s (seeds tried: %v)", titles(q), e.radio.seedList())
	}
}

func TestStuckAutoplayHoldIsReleasedWhenNothingPlays(t *testing.T) {
	// A room saved with the hold on and nothing playing (e.g. Clear queue while idle, then a
	// restart) must still get autoplay as soon as the host opens it.
	fy := &fakeForYou{songs: []room.Song{song("f1"), song("f2")}}
	e := newEnv(t, func(o *Options) { o.ForYou = fy; o.AutoplayTarget = 2 })
	e.store.mu.Lock()
	rm := e.store.rooms[testCode]
	rm.AutoplayHold = true
	rm.LastPlayedVideoID = song("old").VideoID
	e.store.mu.Unlock()
	h := e.host()
	// The room had played songs before, so the first pick starts playing right away.
	np := h.expectNowPlaying("autoplay despite the saved hold", func(p NowPlayingPayload) bool { return p.Item != nil })
	if np.Item.Song.Title != "Song f1" || !np.Item.IsAutoplay {
		t.Fatalf("now playing = %+v", np.Item)
	}
}

func TestSessionsPresence(t *testing.T) {
	e := newEnv(t)
	sessions := NewSessions(e.hub, &memSessions{memStore: e.store})
	ctx := context.Background()
	if p, err := sessions.Presence(ctx); err != nil || p.State != "idle" {
		t.Fatalf("nothing playing: %+v %v", p, err)
	}
	h, _ := startPlaying(t, e)
	p, err := sessions.Presence(ctx)
	if err != nil || p.State != "playing" || p.Title != "Song s1" || p.DurationSeconds != 180 || p.VideoID != song("s1").VideoID {
		t.Fatalf("playing: %+v %v", p, err)
	}
	h.send(TypeHostPause, struct{}{}, "")
	eventually(t, "paused", func() bool { p, _ := sessions.Presence(ctx); return p.State == "paused" })
}

func (c *wsc) expectHistory(desc string, pred func(HistoryPayload) bool) HistoryPayload {
	c.t.Helper()
	var p HistoryPayload
	c.expectMatch(TypeHistory, desc, func(m inMsg) bool {
		p = HistoryPayload{}
		_ = json.Unmarshal(m.Payload, &p)
		return pred(p)
	})
	return p
}

func TestPlayedListAddAgainAndPlaySong(t *testing.T) {
	cat := fakeCatalog{song("s1").VideoID: song("s1"), song("s2").VideoID: song("s2")}
	e := newEnv(t, func(o *Options) { o.Catalog = cat })
	h, cur := startPlaying(t, e)
	g := e.join("ann", "")
	g.expectHistory("empty on join", func(p HistoryPayload) bool { return len(p.Items) == 0 })
	h.send(TypeAddSong, AddSongPayload{Song: song("s2")}, "")
	h.send(TypeHostPopNext, CurrentItemPayload{CurrentItemID: cur}, "")
	p := g.expectHistory("s1 played", func(p HistoryPayload) bool { return len(p.Items) == 1 })
	if it := p.Items[0]; it.Song.Title != "Song s1" || !it.ByHost || it.AddedBy == nil || it.PlayedAt.IsZero() {
		t.Fatalf("played item = %+v", it)
	}
	// "Add again" works even when the search catalog forgot the song (it's the server's own data).
	delete(cat, song("s1").VideoID)
	g.send(TypeAddSong, AddSongPayload{Song: song("s1")}, "")
	g.expectQueue("s1 again", hasTitles("Song s1"))
	// Only the host plays a Played song right away.
	g.send(TypeHostPlaySong, PlaySongPayload{VideoID: song("s1").VideoID}, "")
	g.expectError(CodeNotHost)
	h.send(TypeHostPlaySong, PlaySongPayload{VideoID: song("s1").VideoID}, "")
	g.expectNowPlaying("s1 plays now", func(p NowPlayingPayload) bool { return p.Item != nil && p.Item.Song.Title == "Song s1" })
	g.expectHistory("s2 joined Played", func(p HistoryPayload) bool { return len(p.Items) == 2 && p.Items[1].Song.Title == "Song s2" })
	h.send(TypeHostPlaySong, PlaySongPayload{VideoID: song("zz").VideoID}, "")
	h.expectError(room.CodeItemNotFound)
}

func TestGuestsCannotUseTheHostsName(t *testing.T) {
	e := newEnv(t, func(o *Options) { o.CohostNickname = "the real secret" })
	for i, name := range []string{"Host", "  host ", "CO-HOST", "Ho\u200bst"} {
		g := e.dialRaw(name)
		g.send(TypeJoinRoom, JoinPayload{GuestID: fmt.Sprintf("guest-spoof-%04d", i), Nickname: name}, "")
		var j JoinedPayload
		g.expectPayload(TypeJoined, &j)
		g.publicID = j.PublicID
		var r RosterPayload
		g.expectPayload(TypeRoster, &r)
		for _, u := range r.Users {
			if u.PublicID == g.publicID && (u.Nickname != "Guest" || u.Role != RoleGuest) {
				t.Fatalf("%q shows as %q (%s)", name, u.Nickname, u.Role)
			}
		}
		g.conn.Close()
	}
	co := e.dialRaw("cohost")
	co.send(TypeJoinRoom, JoinPayload{GuestID: "guest-cohost-0000", Nickname: "The Real Secret"}, "")
	var cj JoinedPayload
	co.expectPayload(TypeJoined, &cj)
	co.publicID = cj.PublicID
	var r RosterPayload
	co.expectPayload(TypeRoster, &r)
	found := false
	for _, u := range r.Users {
		found = found || (u.PublicID == co.publicID && u.Nickname == CohostDisplayName && u.Role == RoleCohost)
	}
	if !found {
		t.Fatalf("the real co-host still shows as Host: %+v", r.Users)
	}
}

func TestConnGuard(t *testing.T) {
	g := newConnGuard()
	now := time.Now()
	for i := 0; i < connBurst; i++ {
		if r := g.acquire("1.2.3.4", now); r != "" {
			t.Fatalf("connection %d refused: %s", i, r)
		}
	}
	if r := g.acquire("1.2.3.4", now); r != CodeRateLimited {
		t.Fatalf("burst over: %q", r)
	}
	if r := g.acquire("5.6.7.8", now); r != "" {
		t.Fatalf("another person: %q", r)
	}
	// Later, the rate allows more, but never more than connMaxPerIP open at once.
	later := now.Add(time.Hour)
	for i := connBurst; i < connMaxPerIP; i++ {
		if r := g.acquire("1.2.3.4", later.Add(time.Duration(i)*connRateEvery)); r != "" {
			t.Fatalf("connection %d refused: %s", i, r)
		}
	}
	if r := g.acquire("1.2.3.4", later.Add(time.Hour)); r != "too_many_connections" {
		t.Fatalf("cap: %q", r)
	}
	g.release("1.2.3.4", later.Add(time.Hour))
	if r := g.acquire("1.2.3.4", later.Add(2*time.Hour)); r != "" {
		t.Fatalf("after a release: %q", r)
	}
}

func TestTunnelVisitorsAreLimitedButTheHostPCIsNot(t *testing.T) {
	oldEvery, oldBurst, oldMax := connRateEvery, connBurst, connMaxPerIP
	connRateEvery, connBurst, connMaxPerIP = time.Hour, 3, 3
	defer func() { connRateEvery, connBurst, connMaxPerIP = oldEvery, oldBurst, oldMax }()
	e := newEnv(t)
	tunnel := http.Header{"CF-Connecting-IP": {"203.0.113.50"}, "Cf-Ray": {"x"}}
	var conns []*websocket.Conn
	for i := 0; i < 3; i++ {
		c, _, err := websocket.DefaultDialer.Dial(e.wsURL(), tunnel)
		if err != nil {
			t.Fatalf("tunnel dial %d: %v", i, err)
		}
		conns = append(conns, c)
	}
	_, resp, err := websocket.DefaultDialer.Dial(e.wsURL(), tunnel)
	if err == nil || resp == nil || resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("4th tunnel connection: err=%v resp=%v", err, resp)
	}
	// Another person through the tunnel, and the host PC (no proxy headers), are unaffected.
	other := http.Header{"CF-Connecting-IP": {"198.51.100.7"}}
	if c, _, err := websocket.DefaultDialer.Dial(e.wsURL(), other); err != nil {
		t.Fatalf("another visitor: %v", err)
	} else {
		c.Close()
	}
	for i := 0; i < 6; i++ {
		c, _, err := websocket.DefaultDialer.Dial(e.wsURL(), nil)
		if err != nil {
			t.Fatalf("host PC dial %d: %v", i, err)
		}
		c.Close()
	}
	for _, c := range conns {
		c.Close()
	}
}

type fakeHistory struct {
	mu    sync.Mutex
	added []string
}

func (f *fakeHistory) AddHistory(_ context.Context, videoID string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.added = append(f.added, videoID)
	return nil
}

func (f *fakeHistory) list() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string{}, f.added...)
}

func TestListenedSongsGoToTheAccountHistory(t *testing.T) {
	hist := &fakeHistory{}
	e := newEnv(t, func(o *Options) { o.History = hist })
	h, cur := startPlaying(t, e) // s1: the host's own pick
	report := func(item string, ms int64) {
		h.send(TypeHostPlayback, PlaybackPayload{ItemID: item, State: "playing", PositionMs: ms}, "")
	}
	settle := func() { time.Sleep(150 * time.Millisecond) }
	report(cur, 10_000) // a quick listen doesn't count
	settle()
	if got := hist.list(); len(got) != 0 {
		t.Fatalf("recorded too early: %v", got)
	}
	report(cur, 31_000)
	report(cur, 60_000)
	settle()
	if got := hist.list(); len(got) != 1 || got[0] != song("s1").VideoID {
		t.Fatalf("host pick after 30 s: %v (want it once)", got)
	}
	// A guest's request plays: never added to the owner's history.
	g := e.join("ann", "")
	g.send(TypeAddSong, AddSongPayload{Song: song("g1")}, "")
	h.expectQueue("g1 queued", hasTitles("Song g1"))
	h.send(TypeHostPopNext, CurrentItemPayload{CurrentItemID: cur}, "")
	np := h.expectNowPlaying("g1 playing", func(p NowPlayingPayload) bool { return p.Item != nil && p.Item.Song.Title == "Song g1" })
	report(np.Item.ID, 120_000)
	settle()
	if got := hist.list(); len(got) != 1 {
		t.Fatalf("a guest's song was recorded: %v", got)
	}
	// A short host pick counts after half of it.
	short := song("sh")
	short.DurationSeconds = 40
	h.send(TypeAddSong, AddSongPayload{Song: short}, "")
	h.expectQueue("short queued", hasTitles("Song sh"))
	h.send(TypeHostPopNext, CurrentItemPayload{CurrentItemID: np.Item.ID}, "")
	np = h.expectNowPlaying("short playing", func(p NowPlayingPayload) bool { return p.Item != nil && p.Item.Song.Title == "Song sh" })
	report(np.Item.ID, 21_000)
	settle()
	if got := hist.list(); len(got) != 2 || got[1] != short.VideoID {
		t.Fatalf("short song after half: %v", got)
	}
}

// --- Phase 19: dislike, autoplay styles, Host Audio Mode, join alerts -----------------------------

func TestHostDislikeSkipsAndExcludes(t *testing.T) {
	acct := &fakeAccount{connected: true, liked: map[string]bool{}}
	fy := &fakeForYou{songs: []room.Song{song("f1"), song("f2"), song("f3")}}
	e := newEnv(t, func(o *Options) { o.Account = acct; o.ForYou = fy; o.AutoplayTarget = 2 })
	h := e.host()
	h.expectQueue("autoplay", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 2 })
	h.send(TypeHostPopNext, CurrentItemPayload{}, "")
	np := h.expectNowPlaying("f1 plays", func(p NowPlayingPayload) bool { return p.Item != nil })
	bad := np.Item.Song.VideoID
	g := e.join("ann", "")
	// Guests (and co-hosts/moderators) can't rate: it's the host's own account.
	g.send(TypeHostRate, RatePayload{VideoID: bad, Rating: RatingDislike}, "")
	g.expectError(CodeNotHost)
	h.send(TypeHostRate, RatePayload{VideoID: bad, Rating: "meh"}, "")
	h.expectError(CodeInvalidMessage)
	h.send(TypeHostRate, RatePayload{VideoID: bad, Rating: RatingDislike}, "")
	cur := g.expectNowPlaying("disliked song skipped", func(p NowPlayingPayload) bool { return p.Item != nil && p.Item.Song.VideoID != bad })
	var ls LikeStatusPayload
	h.expectMatch(TypeLikeStatus, "disliked", func(m inMsg) bool { _ = json.Unmarshal(m.Payload, &ls); return ls.Disliked })
	if ls.Liked || ls.VideoID != bad {
		t.Fatalf("like status = %+v", ls)
	}
	// For You keeps offering it, but it never comes back.
	waitUntil(t, "a refill after the dislike", func() bool {
		fy.mu.Lock()
		defer fy.mu.Unlock()
		return len(fy.excludes) > 0 && slices.Contains(fy.excludes[len(fy.excludes)-1], bad)
	})
	time.Sleep(150 * time.Millisecond)
	for {
		select {
		case m := <-g.msgs:
			if (m.Type == TypeQueueUpdated || m.Type == TypeNowPlaying) && strings.Contains(string(m.Payload), `"videoId":"`+bad+`"`) && m.Type == TypeQueueUpdated {
				t.Fatalf("disliked song came back: %s", m.Payload)
			}
			continue
		default:
		}
		break
	}
	acct.mu.Lock()
	rates := strings.Join(acct.rates, ",")
	acct.disliked[bad] = false // like YouTube: its read API never reports dislikes
	acct.mu.Unlock()
	if !strings.Contains(rates, bad+"=dislike") {
		t.Fatalf("account not told: %s", rates)
	}
	// A guest requests it anyway (requests are allowed) and it plays: the host still sees it as
	// disliked (the room remembers), and can clear the dislike.
	g.send(TypeAddSong, AddSongPayload{Song: song("f1")}, "")
	g.expectQueue("requested", func(q QueueUpdatedPayload) bool {
		for _, it := range q.Queue {
			if it.Song.VideoID == bad && !it.IsAutoplay {
				return true
			}
		}
		return false
	})
	for i := 0; i < 5 && cur.Item.Song.VideoID != bad; i++ {
		h.send(TypeHostSkip, CurrentItemPayload{CurrentItemID: cur.Item.ID}, "")
		prev := cur.Item.ID
		cur = g.expectNowPlaying("next", func(p NowPlayingPayload) bool { return p.Item != nil && p.Item.ID != prev })
	}
	if cur.Item.Song.VideoID != bad {
		t.Fatal("the requested song never played")
	}
	h.expectMatch(TypeLikeStatus, "status while it plays", func(m inMsg) bool { _ = json.Unmarshal(m.Payload, &ls); return ls.VideoID == bad })
	if !ls.Disliked {
		t.Fatalf("the room's dislike must show even though YouTube doesn't report it: %+v", ls)
	}
	h.send(TypeHostRate, RatePayload{VideoID: bad, Rating: RatingNone}, "")
	h.expectMatch(TypeLikeStatus, "cleared", func(m inMsg) bool { _ = json.Unmarshal(m.Payload, &ls); return ls.VideoID == bad && !ls.Disliked })
}

func TestAutoplayStyleSetting(t *testing.T) {
	fy := &fakeForYou{songs: []room.Song{song("f1"), song("f2")}}
	e := newEnv(t, func(o *Options) { o.ForYou = fy; o.AutoplayTarget = 3; o.CohostNickname = "secret" })
	h := e.host()
	h.expectQueue("familiar autoplay", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 2 && q.AutoplayStyle == "familiar" })
	g := e.join("ann", "")
	g.send(TypeHostStyle, StylePayload{Style: room.StyleParty}, "")
	g.expectError(CodeNotHost)
	h.send(TypeHostStyle, StylePayload{Style: "polka"}, "")
	h.expectError(CodeInvalidMessage)
	fy.mu.Lock()
	fy.songs = []room.Song{song("p1"), song("p2")}
	fy.mu.Unlock()
	co := e.join("secret", "")
	co.send(TypeHostStyle, StylePayload{Style: room.StyleParty}, "")
	q := g.expectQueue("party refill", func(q QueueUpdatedPayload) bool { return q.AutoplayStyle == "party" && titles(q) == "Song p1,Song p2" })
	if len(q.Queue) != 2 {
		t.Fatalf("queue = %s", titles(q))
	}
	fy.mu.Lock()
	last := fy.styles[len(fy.styles)-1]
	fy.mu.Unlock()
	if last != room.StyleParty {
		t.Fatalf("For You asked with style %q", last)
	}
}

func TestPartyStyleWorksWithoutAnAccount(t *testing.T) {
	fy := &fakeForYou{err: codeErr("not_connected")}
	e := newEnv(t, func(o *Options) { o.ForYou = fy; o.AutoplayTarget = 3 })
	h := e.host()
	waitUntil(t, "for you tried once", func() bool { return fy.count() >= 1 })
	fy.mu.Lock()
	fy.err, fy.songs = nil, []room.Song{song("p1")}
	fy.mu.Unlock()
	h.send(TypeHostStyle, StylePayload{Style: room.StyleChill}, "")
	h.expectQueue("chill without an account", func(q QueueUpdatedPayload) bool { return titles(q) == "Song p1" })
}

func TestHostAudioModeIsBroadcast(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	g := e.join("ann", "")
	g.send(TypeHostAudio, HostAudioPayload{On: true}, "")
	g.expectError(CodeNotHost)
	h.send(TypeHostAudio, HostAudioPayload{On: true}, "")
	g.expectQueue("host audio on", func(q QueueUpdatedPayload) bool { return q.HostAudioOnly })
	late := e.join("bob", "")
	late.expectQueue("snapshot carries it", func(q QueueUpdatedPayload) bool { return q.HostAudioOnly })
	h.send(TypeHostAudio, HostAudioPayload{On: false}, "")
	g.expectQueue("host audio off", func(q QueueUpdatedPayload) bool { return !q.HostAudioOnly })
}

func TestJoinAlertsGoToTheHostTabOnly(t *testing.T) {
	e := newEnv(t, func(o *Options) { o.CohostNickname = "secret" })
	h := e.host()
	g := e.join("ann", "")
	var pj PersonJoinedPayload
	h.expectPayload(TypePersonJoined, &pj)
	if pj.Nickname != "ann" || pj.Role != RoleGuest {
		t.Fatalf("alert = %+v", pj)
	}
	co := e.join("secret", "")
	h.expectPayload(TypePersonJoined, &pj)
	if pj.Nickname != CohostDisplayName || pj.Role != RoleCohost {
		t.Fatalf("co-host alert = %+v (the secret must never show)", pj)
	}
	// Ann refreshes (leaves and comes back right away): not announced again.
	g.conn.Close()
	time.Sleep(100 * time.Millisecond)
	g2 := e.join("ann", "")
	_ = g2
	b := e.join("bob", "")
	h.expectPayload(TypePersonJoined, &pj)
	if pj.Nickname != "bob" {
		t.Fatalf("expected bob next (ann's refresh must be quiet), got %+v", pj)
	}
	// Guests and the co-host never receive join alerts.
	time.Sleep(150 * time.Millisecond)
	for _, c := range []*wsc{b, co} {
		c.drainNo(t, TypePersonJoined)
	}
}

func waitUntil(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(waitFor)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// drainNo reads whatever this client has received so far and fails if any message is msgType.
func (c *wsc) drainNo(t *testing.T, msgType string) {
	t.Helper()
	for {
		select {
		case m := <-c.msgs:
			if m.Type == msgType {
				t.Fatalf("%s received %s: %s", c.name, msgType, m.Payload)
			}
		default:
			return
		}
	}
}

func TestRemoveOwnAndVoteOff(t *testing.T) {
	e := newEnv(t)
	h := e.host()
	ann := e.join("ann", "")
	others := []*wsc{e.join("bob", ""), e.join("cat", ""), e.join("dan", ""), e.join("eve", "")}

	// Ann removes her own fresh song; once someone else votes for the next one, she can't.
	ann.send(TypeAddSong, AddSongPayload{Song: song("a1")}, "")
	q := ann.expectQueue("a1", hasTitles("Song a1"))
	if !q.Queue[0].CanRemove || q.Queue[0].CanVoteOff {
		t.Fatalf("adder flags = %+v", q.Queue[0])
	}
	ann.send(TypeRemoveOwn, ItemPayload{ItemID: q.Queue[0].ID}, "")
	ann.expectQueue("a1 gone", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 0 })

	ann.send(TypeAddSong, AddSongPayload{Song: song("a2")}, "")
	q = others[0].expectQueue("a2", hasTitles("Song a2"))
	id := q.Queue[0].ID
	if q.Queue[0].CanRemove || !q.Queue[0].CanVoteOff || q.Queue[0].RemoveNeeded != 4 {
		t.Fatalf("other's flags = %+v (6 people, adder excluded: 4 needed)", q.Queue[0])
	}
	others[0].send(TypeToggleVote, ItemPayload{ItemID: id}, "")
	ann.expectQueue("bob voted", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 1 && !q.Queue[0].CanRemove })
	ann.send(TypeRemoveOwn, ItemPayload{ItemID: id}, "r1")
	if ep := ann.expectError(room.CodeCannotRemove); ep.RequestID != "r1" {
		t.Fatalf("requestId = %q", ep.RequestID)
	}

	// Four of the five others vote it off (bob's remove vote replaces his upvote).
	for i, o := range others {
		o.send(TypeToggleVoteOff, ItemPayload{ItemID: id}, "")
		if i < 3 {
			want := i + 1
			h.expectQueue(fmt.Sprintf("%d remove votes", want), func(q QueueUpdatedPayload) bool {
				return len(q.Queue) == 1 && q.Queue[0].RemoveVotes == want && q.Queue[0].RemoveNeeded == 4
			})
		}
	}
	h.expectQueue("voted off", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 0 })
	ann.expectError(CodeSongVotedOff)
	others[0].expectNo(TypeError, 200*time.Millisecond)

	// Blocked for guests for a while.
	ann.send(TypeAddSong, AddSongPayload{Song: song("a2")}, "r2")
	ann.expectError(room.CodeVotedOff)
}

func TestVoteOffAfterSomeoneLeaves(t *testing.T) {
	old := VoteOffLeaveGrace
	VoteOffLeaveGrace = 100 * time.Millisecond
	t.Cleanup(func() { VoteOffLeaveGrace = old })

	e := newEnv(t)
	h := e.host()
	ann := e.join("ann", "")
	bob, cat, dan := e.join("bob", ""), e.join("cat", ""), e.join("dan", "")
	eve := e.join("eve", "")
	ann.send(TypeAddSong, AddSongPayload{Song: song("x")}, "")
	q := h.expectQueue("x", hasTitles("Song x"))
	id := q.Queue[0].ID
	for _, o := range []*wsc{bob, cat, dan} { // 5 others: 4 needed
		o.send(TypeToggleVoteOff, ItemPayload{ItemID: id}, "")
	}
	h.expectQueue("3 of 4", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 1 && q.Queue[0].RemoveVotes == 3 })

	// Eve leaves: after the grace, 4 others -> 3 needed, so the song goes.
	_ = eve.conn.Close()
	h.expectQueue("voted off after a leave", func(q QueueUpdatedPayload) bool { return len(q.Queue) == 0 })
	ann.expectError(CodeSongVotedOff)
}
