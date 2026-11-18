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

	"github.com/Erickln/Synthicate/backend/internal/httpsec"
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
	// It also turns on the Host-name allowlist (DNS rebinding protection).
	HostOnlyRooms bool
	// AllowedOrigins: browser origins that may POST (CSRF) — the same list the WebSocket hub uses.
	// Empty: same host only.
	AllowedOrigins []string
	// AllowedHosts: extra host names the server answers to in party mode (besides loopback and the
	// hosts of PublicURL and AllowedOrigins).
	AllowedHosts []string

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
	if d.HostOnlyRooms {
		r.Use(s.hostAllowlist(partyHosts(d)))
	}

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
		r.With(d.CreateLimiter.Middleware, s.sameSite).Post("/rooms", s.createRoom)
		r.Get("/rooms/{code}", s.getRoom)
		if d.Sessions != nil {
			r.Get("/session", s.getSession)
			// Not rate-limited: a claim creates at most one party, and in party mode only this PC may
			// claim at all. A host who refreshes a few times must never be locked out.
			r.With(s.sameSite).Post("/session/host", s.claimHost)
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

// securityHeaders: no MIME sniffing, our pages can't be framed by other sites (clickjacking), no
// camera/mic/location/payment access. Referrer-Policy is the browser default, set explicitly:
// YouTube's player needs the referrer's origin (error 153 without it).
func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()")
		next.ServeHTTP(w, r)
	})
}

func viaProxy(r *http.Request) bool { return httpsec.ViaProxy(r) }

// partyHosts are the host names the party answers to: this PC, the public link, and the origins
// allowed to connect (e.g. the WSL address fallback).
func partyHosts(d Deps) []string {
	hosts := append([]string{}, httpsec.Loopback...)
	hosts = append(hosts, httpsec.HostsFromURLs(d.PublicURL)...)
	hosts = append(hosts, httpsec.HostsFromURLs(d.AllowedOrigins...)...)
	return append(hosts, d.AllowedHosts...)
}

// hostAllowlist refuses requests for any other host name. A web page the host has open can't
// reach the party through DNS rebinding (its requests carry the attacker's host name).
func (s *server) hostAllowlist(allowed []string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !httpsec.HostAllowed(r.Host, allowed) {
				s.Logger.Warn("refused a request for an unknown host name", "host", r.Host)
				writeError(w, http.StatusMisdirectedRequest, "misdirected_request", "unknown host")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// sameSite refuses state-changing requests a browser sent from another site (CSRF): e.g. a page
// the host has open posting to http://localhost:8090/api/session/host.
func (s *server) sameSite(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if httpsec.CrossSite(r, s.AllowedOrigins) {
			s.Logger.Warn("refused a cross-site request", "path", r.URL.Path)
			writeError(w, http.StatusForbidden, "cross_site", "cross-site requests are not allowed")
			return
		}
		next.ServeHTTP(w, r)
	})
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
