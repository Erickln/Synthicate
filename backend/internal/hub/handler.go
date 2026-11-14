package hub

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/Erickln/DemocraJam/backend/internal/room"
)

// Handler serves GET /ws?room=CODE. The room is validated before upgrading so the client gets
// a normal HTTP error (400/404) instead of a WebSocket that closes immediately.
func (h *Hub) Handler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		code := room.NormalizeCode(r.URL.Query().Get("room"))
		if !room.ValidCode(code) {
			writeHTTPError(w, http.StatusBadRequest, "invalid_room_code", "room codes are 4 characters")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		_, err := h.getOrLoad(ctx, code)
		cancel()
		switch {
		case errors.Is(err, ErrRoomNotFound):
			writeHTTPError(w, http.StatusNotFound, CodeRoomNotFound, "room not found or expired")
			return
		case errors.Is(err, ErrShuttingDown):
			writeHTTPError(w, http.StatusServiceUnavailable, CodeInternal, "server is restarting")
			return
		case err != nil:
			h.log.Error("ws: load room failed", "code", code, "err", err)
			writeHTTPError(w, http.StatusInternalServerError, CodeInternal, "could not load room")
			return
		}
		conn, err := h.upgrader.Upgrade(w, r, nil)
		if err != nil {
			return // the upgrader already wrote an HTTP error (e.g. 403 bad origin)
		}
		h.serveConn(conn, code)
	}
}

func sameHost(origin, host string) bool {
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	return strings.EqualFold(u.Host, host)
}

func writeHTTPError(w http.ResponseWriter, status int, code, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": code, "message": msg}})
}
