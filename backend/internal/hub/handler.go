package hub

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/Erickln/Synthicate/backend/internal/httpsec"
	"github.com/Erickln/Synthicate/backend/internal/room"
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
		// Visitors through the tunnel: limits per person (see connguard.go). The host PC is exempt.
		if httpsec.ViaProxy(r) {
			ip := httpsec.ClientIP(r)
			if reason := h.guard.acquire(ip, time.Now()); reason != "" {
				h.log.Warn("ws: connection refused", "reason", reason)
				w.Header().Set("Retry-After", strconv.Itoa(int(connRateEvery.Seconds())))
				writeHTTPError(w, http.StatusTooManyRequests, reason, "too many connections from your network, try again shortly")
				return
			}
			defer h.guard.release(ip, time.Now())
		}
		conn, err := h.upgrader.Upgrade(w, r, nil)
		if err != nil {
			return // the upgrader already wrote an HTTP error (e.g. 403 bad origin)
		}
		h.serveConn(conn, code)
	}
}

func writeHTTPError(w http.ResponseWriter, status int, code, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": code, "message": msg}})
}
