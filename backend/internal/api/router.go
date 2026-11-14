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

	"github.com/Erickln/DemocraJam/backend/internal/room"
)

// RoomStore is the subset of room.Repository used by handlers.
type RoomStore interface {
	Create(ctx context.Context) (*room.Room, string, error)
	GetByCode(ctx context.Context, code string) (*room.Room, error)
}

// Searcher is the subset of search.Client used by handlers.
type Searcher interface {
	Search(ctx context.Context, q string) ([]room.Song, error)
}

type Deps struct {
	Rooms     RoomStore
	Search    Searcher
	PingMongo func(ctx context.Context) error
	Logger    *slog.Logger
	WS        http.Handler // GET /ws (WebSocket hub); optional
	Static    http.Handler // built SPA (party mode); optional
	PublicURL string       // public base URL for join links/QR (e.g. the quick-tunnel URL); optional

	// Optional overrides (tests). Zero values use production defaults.
	CreateLimiter *RateLimiter
	SearchLimiter *RateLimiter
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
	s := &server{d}

	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(s.logRequests)
	r.Use(middleware.Recoverer)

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
		r.With(d.SearchLimiter.Middleware).Get("/search", s.search)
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
