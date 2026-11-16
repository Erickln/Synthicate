package hub

import (
	"context"
	"errors"
	"sync"

	"github.com/Erickln/Synthicate/backend/internal/room"
)

// SessionStore is what single-room mode needs from persistence (implemented by room.Repository).
type SessionStore interface {
	FindActive(ctx context.Context) (*room.Room, error)
	Create(ctx context.Context) (*room.Room, string, error)
	SetHostTokenHash(ctx context.Context, code, hash string) error
}

// Sessions implements single-room mode: one active party at a time, found without a room code.
type Sessions struct {
	hub   *Hub
	store SessionStore
	mu    sync.Mutex // serializes ClaimHost so two host tabs can't create two parties
}

func NewSessions(h *Hub, store SessionStore) *Sessions { return &Sessions{hub: h, store: store} }

// ActiveCode returns the current party's room code, or room.ErrNotFound.
func (s *Sessions) ActiveCode(ctx context.Context) (string, error) {
	rm, err := s.store.FindActive(ctx)
	if err != nil {
		return "", err
	}
	return rm.RoomCode, nil
}

// ClaimHost returns the party's code and a fresh host token, creating the party if none is active.
// If a party exists, its host token is rotated: whoever may call this (the host PC) can always
// take over, e.g. after clearing the browser.
func (s *Sessions) ClaimHost(ctx context.Context) (code, token string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rm, err := s.store.FindActive(ctx)
	if errors.Is(err, room.ErrNotFound) {
		rm, token, err = s.store.Create(ctx)
		if err != nil {
			return "", "", err
		}
		return rm.RoomCode, token, nil
	}
	if err != nil {
		return "", "", err
	}
	token = room.NewHostToken()
	if err := s.hub.RotateHostToken(ctx, rm.RoomCode, room.HashToken(token), s.store); err != nil {
		return "", "", err
	}
	return rm.RoomCode, token, nil
}

type cmdRotateToken struct {
	hash  string
	reply chan struct{}
}

// RotateHostToken sets a new host token hash. If the room is loaded, its actor applies it (so the
// in-memory copy and the next save carry it); otherwise the store is updated while holding the hub
// lock, so the room can't be loaded with the old hash in between. Existing host connections stay.
func (h *Hub) RotateHostToken(ctx context.Context, code, hash string, store SessionStore) error {
	h.mu.Lock()
	rh, loaded := h.rooms[code]
	if !loaded {
		defer h.mu.Unlock()
		return store.SetHostTokenHash(ctx, code, hash)
	}
	h.mu.Unlock()
	reply := make(chan struct{}, 1)
	select {
	case rh.cmds <- cmdRotateToken{hash: hash, reply: reply}:
	case <-rh.done:
		return h.RotateHostToken(ctx, code, hash, store) // unloaded meanwhile: retry via the store
	case <-ctx.Done():
		return ctx.Err()
	}
	select {
	case <-reply:
		return nil
	case <-rh.done:
		return nil // closed right after applying or before: either way it's not the active party
	case <-ctx.Done():
		return ctx.Err()
	}
}
