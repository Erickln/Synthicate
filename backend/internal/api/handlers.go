package api

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/Erickln/Synthicate/backend/internal/room"
	"github.com/Erickln/Synthicate/backend/internal/search"
)

func (s *server) health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := s.PingMongo(ctx); err != nil {
		s.Logger.Warn("health: mongo ping failed", "err", err)
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "degraded", "mongo": "down"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "mongo": "ok"})
}

// config exposes runtime settings the SPA can't know at build time (the quick-tunnel URL changes
// on every party).
func (s *server) config(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"publicUrl": s.PublicURL, "canCreateRoom": s.canCreateRoom(r)})
}

type createRoomResponse struct {
	Code      string    `json:"code"`
	HostToken string    `json:"hostToken"`
	ExpiresAt time.Time `json:"expiresAt"`
}

func (s *server) createRoom(w http.ResponseWriter, r *http.Request) {
	if !s.canCreateRoom(r) {
		writeError(w, http.StatusForbidden, "forbidden", "only the host can start a party here")
		return
	}
	rm, token, err := s.Rooms.Create(r.Context())
	if err != nil {
		s.Logger.Error("create room failed", "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "could not create room")
		return
	}
	s.Logger.Info("room created", "code", rm.RoomCode)
	writeJSON(w, http.StatusCreated, createRoomResponse{Code: rm.RoomCode, HostToken: token, ExpiresAt: rm.ExpiresAt})
}

type roomResponse struct {
	Code      string    `json:"code"`
	Locked    bool      `json:"locked"`
	CreatedAt time.Time `json:"createdAt"`
	ExpiresAt time.Time `json:"expiresAt"`
}

func (s *server) getRoom(w http.ResponseWriter, r *http.Request) {
	code := room.NormalizeCode(chi.URLParam(r, "code"))
	if !room.ValidCode(code) {
		writeError(w, http.StatusBadRequest, "invalid_room_code", "room codes are 4 characters")
		return
	}
	rm, err := s.Rooms.GetByCode(r.Context(), code)
	if errors.Is(err, room.ErrNotFound) || (err == nil && time.Now().After(rm.ExpiresAt)) {
		// The TTL monitor runs about once a minute, so treat already-expired rooms as gone.
		writeError(w, http.StatusNotFound, "room_not_found", "room not found or expired")
		return
	}
	if err != nil {
		s.Logger.Error("get room failed", "err", err, "code", code)
		writeError(w, http.StatusInternalServerError, "internal_error", "could not load room")
		return
	}
	writeJSON(w, http.StatusOK, roomResponse{Code: rm.RoomCode, Locked: rm.Locked, CreatedAt: rm.CreatedAt, ExpiresAt: rm.ExpiresAt})
}

func (s *server) search(w http.ResponseWriter, r *http.Request) {
	songs, err := s.Search.Search(r.Context(), r.URL.Query().Get("q"))
	if err != nil {
		var se *search.Error
		if errors.As(err, &se) {
			if se.Status >= 500 {
				s.Logger.Warn("search upstream failed", "code", se.Code)
			}
			writeError(w, se.Status, se.Code, se.Message)
			return
		}
		s.Logger.Error("search failed", "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "search failed")
		return
	}
	writeJSON(w, http.StatusOK, songs)
}

// getSession returns the active party (single-room mode): guests join it without a code.
func (s *server) getSession(w http.ResponseWriter, r *http.Request) {
	code, err := s.Sessions.ActiveCode(r.Context())
	if errors.Is(err, room.ErrNotFound) {
		writeError(w, http.StatusNotFound, "no_session", "no party is running")
		return
	}
	if err != nil {
		s.Logger.Error("get session failed", "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "could not load the party")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"code": code})
}

// claimHost creates the party if none is running, or hands the host a fresh token for it.
// In party mode only the host PC may call it (requests through the tunnel get 403).
func (s *server) claimHost(w http.ResponseWriter, r *http.Request) {
	if !s.canCreateRoom(r) {
		writeError(w, http.StatusForbidden, "forbidden", "only the host can start a party here")
		return
	}
	code, token, err := s.Sessions.ClaimHost(r.Context())
	if err != nil {
		s.Logger.Error("claim host failed", "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "could not start the party")
		return
	}
	s.Logger.Info("host claimed party", "code", code)
	writeJSON(w, http.StatusOK, map[string]string{"code": code, "hostToken": token})
}
