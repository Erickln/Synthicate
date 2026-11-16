package hub

import (
	"context"
	"errors"
	"time"

	"github.com/Erickln/Synthicate/backend/internal/room"
)

// Presence is what the party is playing right now, for the host's Discord status
// (GET /api/presence, read by cmd/presence).
type Presence struct {
	State           string `json:"state"` // "playing" | "paused" | "idle"
	Title           string `json:"title,omitempty"`
	Artist          string `json:"artist,omitempty"`
	Art             string `json:"art,omitempty"`
	Kind            string `json:"kind,omitempty"`
	VideoID         string `json:"videoId,omitempty"`
	PositionMs      int64  `json:"positionMs"`
	DurationSeconds int    `json:"durationSeconds,omitempty"`
}

func presenceOf(r *room.Room, now time.Time) Presence {
	np := r.NowPlaying
	if np == nil {
		return Presence{State: "idle"}
	}
	p := Presence{
		State:           "playing",
		Title:           np.Song.Title,
		Artist:          np.Song.Artist,
		Art:             np.Song.Thumbnail,
		Kind:            np.Song.Kind,
		VideoID:         np.Song.VideoID,
		PositionMs:      r.Position(now),
		DurationSeconds: np.Song.DurationSeconds,
	}
	if r.Paused {
		p.State = "paused"
	}
	return p
}

type cmdPresence struct{ reply chan Presence }

// Presence reports the active party's playback (idle when there's no party). A loaded room
// answers from its actor (live timeline); otherwise from the store.
func (s *Sessions) Presence(ctx context.Context) (Presence, error) {
	rm, err := s.store.FindActive(ctx)
	if errors.Is(err, room.ErrNotFound) {
		return Presence{State: "idle"}, nil
	}
	if err != nil {
		return Presence{}, err
	}
	h := s.hub
	h.mu.Lock()
	rh, loaded := h.rooms[rm.RoomCode]
	h.mu.Unlock()
	if !loaded {
		p := presenceOf(rm, h.opts.Now())
		if p.State == "playing" {
			p.State = "paused" // nobody's connected: nothing is actually playing
		}
		return p, nil
	}
	reply := make(chan Presence, 1)
	select {
	case rh.cmds <- cmdPresence{reply: reply}:
	case <-rh.done:
		return Presence{State: "idle"}, nil
	case <-ctx.Done():
		return Presence{}, ctx.Err()
	}
	select {
	case p := <-reply:
		return p, nil
	case <-ctx.Done():
		return Presence{}, ctx.Err()
	}
}
