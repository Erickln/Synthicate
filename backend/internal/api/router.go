// Package api wires the HTTP routes and handlers.
package api

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"github.com/Erickln/Synthicate/backend/internal/hub"
	"github.com/Erickln/Synthicate/backend/internal/room"
)

// RoomStore is the subset of room.Repository used by handlers.
type RoomStore interface {
	Create(ctx context.Context) (*room.Room, string, error)
	GetByCode(ctx context.Context, code string) (*room.Room, error)
}

// SessionService is single-room mode (implemented by hub.Sessions).
type SessionService interface {
	ActiveCode(ctx context.Context) (string, error)
	ClaimHost(ctx context.Context) (code, token string, err error)
}

// Searcher is the subset of search.Client used by handlers.
type Searcher interface {
	Search(ctx context.Context, q string) ([]room.Song, error)
}

// Lyricist fetches lyrics (search.Client); Catalog gives trusted song metadata (search.Client).
type Lyricist interface {
	Lyrics(ctx context.Context, videoID, title, artist string, durationSeconds int) (json.RawMessage, error)
}

// PresenceSource reports what the party plays (hub.Sessions), for the host's Discord status.
type PresenceSource interface {
	Presence(ctx context.Context) (hub.Presence, error)
}

type Catalog interface {
	Lookup(videoID string) (room.Song, bool)
}

type Deps struct {
	Rooms     RoomStore
	Search    Searcher
	Lyrics    Lyricist       // optional: GET /api/lyrics
	Catalog   Catalog        // optional: song metadata for lyrics lookups
	Presence  PresenceSource // optional: GET /api/presence (this PC only)
	PingMongo func(ctx context.Context) error
	Logger    *slog.Logger
	WS        http.Handler // GET /ws (WebSocket hub); optional
	Static    http.Handler // built SPA (party mode); optional
	Sessions  SessionService
	PublicURL string // public base URL for join links/QR (e.g. the quick-tunnel URL); optional
	// HostOnlyRooms: requests that arrived through a proxy/tunnel can't create rooms (party mode).
	HostOnlyRooms bool

	// Optional overrides (tests). Zero values use production defaults.
	CreateLimiter *RateLimiter
	SearchLimiter *RateLimiter
	LyricsLimiter *RateLimiter
}

type server struct {
	Deps
}

// NewRouter builds the HTTP handler for the REST API.
func NewRouter(d Deps) http.Handler {
	if d.Logger == nil {
		d.Logger = slog.Default()
	}
	if d.CreateLimiter == nil {
		d.CreateLimiter = NewRateLimiter(10*time.Second, 3)
	}
	if d.SearchLimiter == nil {
		d.SearchLimiter = NewRateLimiter(500*time.Millisecond, 10)
	}
	if d.LyricsLimiter == nil {
		d.LyricsLimiter = NewRateLimiter(2*time.Second, 6)
	}
	s := &server{d}

	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(s.logRequests)
	r.Use(middleware.Recoverer)
	r.Use(securityHeaders)

	r.NotFound(func(w http.ResponseWriter, req *http.Request) {
		if d.Static != nil && !strings.HasPrefix(req.URL.Path, "/api/") && req.URL.Path != "/ws" {
			d.Static.ServeHTTP(w, req)
			return
		}
		writeError(w, http.StatusNotFound, "not_found", "route not found")
	})
	r.MethodNotAllowed(func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed")
	})

	if d.WS != nil {
		r.Get("/ws", d.WS.ServeHTTP)
	}
	r.Route("/api", func(r chi.Router) {
		r.Get("/health", s.health)
		r.Get("/config", s.config)
		r.With(d.CreateLimiter.Middleware).Post("/rooms", s.createRoom)
		r.Get("/rooms/{code}", s.getRoom)
		if d.Sessions != nil {
			r.Get("/session", s.getSession)
			// Not rate-limited: a claim creates at most one party, and in party mode only this PC may
			// claim at all. A host who refreshes a few times must never be locked out.
			r.Post("/session/host", s.claimHost)
		}
		r.With(d.SearchLimiter.Middleware).Get("/search", s.search)
		if d.Presence != nil {
			r.Get("/presence", s.presence)
		}
		if d.Lyrics != nil {
			r.With(d.LyricsLimiter.Middleware).Get("/lyrics", s.lyrics)
		}
	})
	return r
}

func (s *server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
		next.ServeHTTP(ww, r)
		s.Logger.Info("http",
			"method", r.Method,
			"path", r.URL.Path,
			"status", ww.Status(),
			"durMs", time.Since(start).Milliseconds(),
			"reqId", middleware.GetReqID(r.Context()),
		)
	})
}

// securityHeaders: no MIME sniffing, and our pages can't be framed by other sites (clickjacking).
// Referrer-Policy stays at the browser default: YouTube's player needs the referrer (error 153).
func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		next.ServeHTTP(w, r)
	})
}

// viaProxy reports whether a request came through a proxy or tunnel. cloudflared always adds
// these headers and remote clients can't strip them, so their absence means a direct local request.
func viaProxy(r *http.Request) bool {
	for _, h := range []string{"CF-Connecting-IP", "Cf-Ray", "X-Forwarded-For", "X-Real-IP", "Forwarded"} {
		if r.Header.Get(h) != "" {
			return true
		}
	}
	return false
}

func (s *server) canCreateRoom(r *http.Request) bool {
	return !s.HostOnlyRooms || !viaProxy(r)
}

type errorBody struct {
	Error errorDetail `json:"error"`
}

type errorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, errorBody{errorDetail{code, msg}})
}
