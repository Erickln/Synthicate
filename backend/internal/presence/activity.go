// Package presence shows the party's music as the host's Discord status (Rich Presence), by
// talking to the Discord desktop app on the same PC (cmd/presence).
package presence

import (
	"strings"
	"time"
	"unicode/utf8"
)

// Snapshot is GET /api/presence: what the party plays now (+ the public link).
type Snapshot struct {
	State           string `json:"state"` // "playing" | "paused" | "idle" | "offline" (party unreachable)
	Title           string `json:"title,omitempty"`
	Artist          string `json:"artist,omitempty"`
	Art             string `json:"art,omitempty"`
	Kind            string `json:"kind,omitempty"`
	VideoID         string `json:"videoId,omitempty"`
	PositionMs      int64  `json:"positionMs"`
	DurationSeconds int    `json:"durationSeconds,omitempty"`
	PublicURL       string `json:"publicUrl,omitempty"`
}

// Activity is Discord's Rich Presence activity (SET_ACTIVITY args.activity).
type Activity struct {
	Type       int         `json:"type,omitempty"` // 2 = Listening
	Details    string      `json:"details,omitempty"`
	State      string      `json:"state,omitempty"`
	Timestamps *Timestamps `json:"timestamps,omitempty"`
	Assets     *Assets     `json:"assets,omitempty"`
	Buttons    []Button    `json:"buttons,omitempty"`
}

type Timestamps struct {
	Start int64 `json:"start,omitempty"` // unix ms
	End   int64 `json:"end,omitempty"`
}

type Assets struct {
	LargeImage string `json:"large_image,omitempty"`
	LargeText  string `json:"large_text,omitempty"`
	SmallImage string `json:"small_image,omitempty"`
	SmallText  string `json:"small_text,omitempty"`
}

type Button struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

const (
	TypeListening = 2
	LogoPath      = "/presence-logo.png" // served by the app; Discord fetches it via the public link
)

// ActivityFor turns the party's state into the Discord status: title + "by artist", album art with a
// small Synthicate badge, the elapsed/remaining bar while playing, and a "Join the party" button.
// nil means "clear the status" (the party isn't reachable).
func ActivityFor(s Snapshot, now time.Time) *Activity {
	public := httpsURL(strings.TrimRight(s.PublicURL, "/"))
	logo := ""
	if public != "" {
		logo = public + LogoPath
	}
	var buttons []Button
	if public != "" {
		buttons = []Button{{Label: "Join the party", URL: public + "/"}}
	}
	switch s.State {
	case "playing", "paused":
		a := &Activity{
			Type:    TypeListening,
			Details: text(s.Title, "Unknown song"),
			State:   text(by(s.Artist), "Synthicate"),
			Buttons: buttons,
		}
		art := httpsURL(s.Art)
		large, small := art, logo
		if large == "" {
			large, small = logo, ""
		}
		if large != "" {
			a.Assets = &Assets{LargeImage: large, LargeText: text(strings.TrimSuffix(s.Title+" — "+s.Artist, " — "), "Synthicate")}
			if small != "" {
				a.Assets.SmallImage, a.Assets.SmallText = small, "Synthicate"
			}
		}
		if s.State == "paused" {
			a.State = text("Paused · "+by(s.Artist), "Paused")
			return a
		}
		start := now.UnixMilli() - max(s.PositionMs, 0)
		a.Timestamps = &Timestamps{Start: start}
		if s.DurationSeconds > 0 {
			a.Timestamps.End = start + int64(s.DurationSeconds)*1000
		}
		return a
	case "idle":
		a := &Activity{Type: TypeListening, Details: "Waiting for the next song", State: "Synthicate party", Buttons: buttons}
		if logo != "" {
			a.Assets = &Assets{LargeImage: logo, LargeText: "Synthicate"}
		}
		return a
	default:
		return nil
	}
}

func by(artist string) string {
	if strings.TrimSpace(artist) == "" {
		return ""
	}
	return "by " + artist
}

// text fits Discord's limits: 2–128 characters (falls back when too short).
func text(s, fallback string) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) < 2 {
		s = fallback
	}
	if utf8.RuneCountInString(s) > 128 {
		s = string([]rune(s)[:127]) + "…"
	}
	return s
}

func httpsURL(u string) string {
	if strings.HasPrefix(u, "https://") && len(u) <= 512 {
		return u
	}
	return ""
}
