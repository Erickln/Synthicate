package launcher

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"regexp"
	"time"
)

var tunnelURLRe = regexp.MustCompile(`https://[a-z0-9-]+\.trycloudflare\.com`)

// TunnelURL finds the quick tunnel's public link in cloudflared's output ("" if not there yet).
func TunnelURL(log string) string { return tunnelURLRe.FindString(log) }

// TunnelState is saved next to the data, so the next start can reuse the same public link
// (cloudflared keeps running after the party stops).
type TunnelState struct {
	PID  int    `json:"pid"`
	URL  string `json:"url"`
	Port int    `json:"port"`
}

func LoadTunnelState(path string) (TunnelState, bool) {
	var t TunnelState
	raw, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(raw, &t) != nil || t.PID <= 0 || TunnelURL(t.URL) != t.URL {
		return TunnelState{}, false
	}
	return t, true
}

func SaveTunnelState(path string, t TunnelState) error {
	raw, _ := json.Marshal(t)
	return os.WriteFile(path, raw, 0o600)
}

// TunnelAnswers reports whether the public link still leads to this PC: Cloudflare answers 502
// (the party isn't listening yet) or 200 through a live tunnel; a dead one gives 530 or nothing.
func TunnelAnswers(ctx context.Context, url string) bool {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url+"/api/health", nil)
	if err != nil {
		return false
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	_ = resp.Body.Close()
	return resp.StatusCode == http.StatusOK || resp.StatusCode == http.StatusBadGateway
}
