package presence

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// Poll sends the party's state when it changes (and every 30 s). Unreachable for ~10 s → "offline"
// (the status is cleared).
func Poll(ctx context.Context, base string, every time.Duration, updates chan<- Snapshot) {
	client := &http.Client{Timeout: 5 * time.Second}
	url := strings.TrimRight(base, "/") + "/api/presence"
	var last Snapshot
	var lastSent time.Time
	fails := 0
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		s, err := fetch(ctx, client, url)
		if err != nil {
			fails++
			if fails < 3 {
				s = last
			} else {
				s = Snapshot{State: "offline"}
			}
		} else {
			fails = 0
		}
		if changed(last, s, every) || time.Since(lastSent) > 30*time.Second {
			select {
			case updates <- s:
				last, lastSent = s, time.Now()
			case <-ctx.Done():
				return
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func fetch(ctx context.Context, client *http.Client, url string) (Snapshot, error) {
	var s Snapshot
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return s, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return s, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return s, fmt.Errorf("party answered %s", resp.Status)
	}
	return s, json.NewDecoder(resp.Body).Decode(&s)
}

// changed: a new song/state/link, or the timeline moved more than expected (a seek/restart).
func changed(a, b Snapshot, every time.Duration) bool {
	if a.State != b.State || a.VideoID != b.VideoID || a.PublicURL != b.PublicURL || a.Title != b.Title {
		return true
	}
	if b.State != "playing" {
		return false
	}
	expected := a.PositionMs + every.Milliseconds()
	diff := b.PositionMs - expected
	return diff > 3000 || diff < -3000
}
