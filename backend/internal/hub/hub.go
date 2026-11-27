package hub

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/websocket"

	"github.com/Erickln/Synthicate/backend/internal/httpsec"
	"github.com/Erickln/Synthicate/backend/internal/room"
)

// Store persists rooms (implemented by room.Repository).
type Store interface {
	GetByCode(ctx context.Context, code string) (*room.Room, error)
	Save(ctx context.Context, rm *room.Room) error
	Delete(ctx context.Context, code string) error
}

// Catalog looks up songs the server itself got from YouTube Music search/radio
// (implemented by search.Client). Used to accept only catalog songs, with trusted metadata.
type Catalog interface {
	Lookup(videoID string) (room.Song, bool)
}

// Importer reads a public YouTube Music playlist (implemented by search.Client).
type Importer interface {
	Playlist(ctx context.Context, playlistID string, limit int) (title string, songs []room.Song, total int, err error)
	// Mix is one song's YouTube Music mix (what a watch?v= link plays), the song first.
	Mix(ctx context.Context, videoID string, limit int) (title string, songs []room.Song, total int, err error)
}

// ForYou returns tracks picked for the connected YouTube Music account (implemented by
// search.Client). Errors with code "not_connected" when no account is connected.
type ForYou interface {
	// exclude: songs already queued / just played (only fresh picks come back);
	// allowVideos=false: songs only (the host turned music videos off).
	// style: the room's autoplay style (room.AutoplayStyles).
	ForYou(ctx context.Context, limit int, exclude []string, allowVideos bool, style string) ([]room.Song, error)
}

// Account reads and sets "like" on the host's connected YouTube Music account (search.Client).
// Errors with code "not_connected" when no account is connected.
type Account interface {
	// Rating / Rate use "like", "dislike" or "none" (search.Rating*).
	Rating(ctx context.Context, videoID string) (string, error)
	Rate(ctx context.Context, videoID, rating string) error
}

// HistoryRecorder adds songs to the connected YouTube Music account's watch history.
type HistoryRecorder interface {
	AddHistory(ctx context.Context, videoID string) error
}

// HistoryMinPlay: a song counts as listened (and goes into the account's history) after this
// much of it played, or half of it when it's shorter. Quick skips don't count.
const HistoryMinPlay = 30 * time.Second

// MixLimit caps how many tracks a song-link (mix) import requests.
const MixLimit = 50

// ImportLimit caps how many tracks one playlist import adds.
const ImportLimit = 200

// RadioLimit is how many related tracks to request per refill (many get de-duplicated away).
const RadioLimit = 25

// Radio fetches related tracks for autoplay (implemented by search.Client).
type Radio interface {
	// allowVideos=false: songs only. Either way songs come first (few music videos).
	Radio(ctx context.Context, videoID string, limit int, allowVideos bool) ([]room.Song, error)
}

type Options struct {
	RoomTTL        time.Duration // activity extends expiry by this much
	HostGrace      time.Duration // wait before announcing host disconnect
	IdleUnload     time.Duration // unload a room from memory after this long with no clients
	ExpiryCheck    time.Duration // how often a loaded room checks its own expiry
	RefillBackoff  time.Duration // wait after a failed/empty radio refill before retrying
	MaxClients     int
	AutoplayTarget int      // keep about this many songs queued: autoplay radio tops the queue up to it
	Catalog        Catalog  // if set, add_song only accepts songs the server got from YouTube Music
	Importer       Importer // reads public YouTube Music playlists for host imports
	Account        Account  // if set, the host tab can like songs on the connected account
	// History: if set, autoplay songs and the host's own songs go into the connected account's
	// YouTube Music watch history once they really played (keeps the owner's recommendations learning).
	History        HistoryRecorder
	ForYou         ForYou        // if set, autoplay prefers the connected account's picks over song radio
	ForYouRetry    time.Duration // after "not_connected", wait this long before asking ForYou again
	CohostNickname string        // joining with this nickname grants full host powers ("" = off)
	AllowedOrigins []string      // empty: Origin host must equal the request Host
	Logger         *slog.Logger
	Now            func() time.Time
	NewID          func() string
}

func (o *Options) defaults() {
	if o.RoomTTL <= 0 {
		o.RoomTTL = 12 * time.Hour
	}
	if o.ForYouRetry <= 0 {
		o.ForYouRetry = 10 * time.Minute
	}
	if o.HostGrace <= 0 {
		o.HostGrace = 3 * time.Second
	}
	if o.IdleUnload <= 0 {
		o.IdleUnload = 2 * time.Minute
	}
	if o.ExpiryCheck <= 0 {
		o.ExpiryCheck = time.Minute
	}
	if o.RefillBackoff <= 0 {
		o.RefillBackoff = 30 * time.Second
	}
	if o.MaxClients <= 0 {
		o.MaxClients = 100
	}
	if o.AutoplayTarget <= 0 {
		o.AutoplayTarget = 10
	}
	if o.Logger == nil {
		o.Logger = slog.Default()
	}
	if o.Now == nil {
		o.Now = func() time.Time { return time.Now().UTC().Truncate(time.Millisecond) }
	}
	if o.NewID == nil {
		o.NewID = func() string { return uuid.NewString() }
	}
}

var (
	ErrRoomNotFound = errors.New("room not found")
	ErrShuttingDown = errors.New("server shutting down")
)

// Hub is the registry of active rooms. Single backend instance: all state is in memory,
// with Mongo as the durable copy.
type Hub struct {
	store    Store
	radio    Radio
	opts     Options
	log      *slog.Logger
	upgrader websocket.Upgrader
	guard    *connGuard // per-IP WebSocket limits for tunnel visitors

	// forYouOffUntil (unix ns): no account connected; use song radio until then.
	forYouOffUntil atomic.Int64

	mu     sync.Mutex
	rooms  map[string]*RoomHub
	closed bool
	wg     sync.WaitGroup
}

func New(store Store, radio Radio, opts Options) *Hub {
	opts.defaults()
	h := &Hub{store: store, radio: radio, opts: opts, log: opts.Logger, rooms: map[string]*RoomHub{}}
	h.guard = newConnGuard()
	h.upgrader = websocket.Upgrader{
		ReadBufferSize:  1024,
		WriteBufferSize: 4096,
		CheckOrigin:     h.checkOrigin,
	}
	return h
}

// getOrLoad returns the room's actor, loading it from the store if needed. Loading happens under
// the hub lock; at this scale (a handful of rooms) the brief serialization is fine.
func (h *Hub) getOrLoad(ctx context.Context, code string) (*RoomHub, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return nil, ErrShuttingDown
	}
	if rh, ok := h.rooms[code]; ok {
		return rh, nil
	}
	rm, err := h.store.GetByCode(ctx, code)
	if errors.Is(err, room.ErrNotFound) {
		return nil, ErrRoomNotFound
	}
	if err != nil {
		return nil, err
	}
	if !h.opts.Now().Before(rm.ExpiresAt) {
		return nil, ErrRoomNotFound
	}
	normalize(rm)
	rh := newRoomHub(h, rm)
	h.rooms[code] = rh
	h.wg.Add(1)
	go rh.run()
	h.log.Info("room loaded", "code", code)
	return rh, nil
}

// normalize fills nil collections in rooms written by older versions.
func normalize(rm *room.Room) {
	if rm.Queue == nil {
		rm.Queue = []room.QueueItem{}
	}
	for i := range rm.Queue {
		if rm.Queue[i].Voters == nil {
			rm.Queue[i].Voters = []string{}
		}
	}
	if rm.RecentlyPlayed == nil {
		rm.RecentlyPlayed = []string{}
	}
	if rm.History == nil {
		rm.History = []room.Played{}
	}
	if rm.PlayedCounts == nil {
		rm.PlayedCounts = map[string]int{}
	}
	if rm.BannedGuests == nil {
		rm.BannedGuests = []string{}
	}
	rm.SortQueue()
}

type joinError struct {
	code      string
	message   string
	closeCode int
}

// join registers c with the room's actor, retrying if the actor is unloading concurrently.
func (h *Hub) join(ctx context.Context, code string, c *Client, hostToken, reqID string) (*RoomHub, *joinError) {
	for attempt := 0; attempt < 5; attempt++ {
		rh, err := h.getOrLoad(ctx, code)
		switch {
		case errors.Is(err, ErrRoomNotFound):
			return nil, &joinError{CodeRoomNotFound, "room not found or expired", CloseRoomNotFound}
		case errors.Is(err, ErrShuttingDown):
			return nil, &joinError{CodeInternal, "server is restarting, try again", websocket.CloseServiceRestart}
		case err != nil:
			h.log.Error("load room failed", "code", code, "err", err)
			return nil, &joinError{CodeInternal, "could not load room", websocket.CloseTryAgainLater}
		}
		reply := make(chan *joinError, 1)
		select {
		case rh.cmds <- cmdJoin{c: c, hostToken: hostToken, reqID: reqID, reply: reply}:
			select {
			case je := <-reply:
				if je != nil {
					return nil, je
				}
				return rh, nil
			case <-rh.done:
				// The actor replies synchronously before it can stop, so check the reply first.
				select {
				case je := <-reply:
					if je != nil {
						return nil, je
					}
					return rh, nil
				default:
				}
			}
		case <-rh.done:
		}
		// The room unloaded under us; its state is flushed, so reloading is safe.
	}
	return nil, &joinError{CodeInternal, "could not join room, try again", websocket.CloseTryAgainLater}
}

func (h *Hub) removeRoom(rh *RoomHub) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.rooms[rh.code] == rh {
		delete(h.rooms, rh.code)
	}
}

// ActiveRooms reports how many rooms are loaded (for tests and diagnostics).
func (h *Hub) ActiveRooms() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.rooms)
}

// Shutdown disconnects everyone (close 1001: clients should reconnect after the restart)
// and flushes every room to the store.
func (h *Hub) Shutdown(ctx context.Context) error {
	h.mu.Lock()
	h.closed = true
	rooms := make([]*RoomHub, 0, len(h.rooms))
	for _, rh := range h.rooms {
		rooms = append(rooms, rh)
	}
	h.mu.Unlock()
	for _, rh := range rooms {
		rh.post(cmdStop{})
	}
	done := make(chan struct{})
	go func() { h.wg.Wait(); close(done) }()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (h *Hub) checkOrigin(r *http.Request) bool {
	return httpsec.OriginAllowed(r, h.opts.AllowedOrigins) // no Origin: a non-browser client (CLI, tests)
}
