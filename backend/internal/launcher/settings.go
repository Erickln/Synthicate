// Package launcher runs a whole Synthicate party from one program (the Windows app,
// Synthicate.exe): the database, the search service, the server, the public link and the Discord
// status, all next to the executable, with no WSL or Docker.
package launcher

import (
	"bufio"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
)

// Settings is what synthicate.env (next to the executable) may set. Unknown keys are ignored.
type Settings struct {
	CohostNickname  string // COHOST_NICKNAME: a guest with this nickname gets host powers
	AutoplaySource  string // AUTOPLAY_SOURCE: "auto" (default) or "radio"
	DiscordClientID string // DISCORD_CLIENT_ID: shows the music as your Discord status
	Tunnel          bool   // TUNNEL: the public link (default on)
	OpenBrowser     bool   // OPEN_BROWSER: open the Host page when ready (default on)
	Ports           Ports  // APP_PORT, MONGO_PORT, SEARCH_PORT
}

// Ports the party listens on (all on 127.0.0.1).
type Ports struct {
	App, Mongo, Search int
}

// DefaultPorts match ./scripts/party.sh, so the Host page keeps its address (and the browser its
// saved preferences) whichever way the party runs.
var DefaultPorts = Ports{App: 8090, Mongo: 27018, Search: 8002}

// TestPorts are for `--instance test` (the build script's self-check), so a check never collides
// with a running party.
var TestPorts = Ports{App: 18190, Mongo: 28128, Search: 18112}

// DefaultSettings are used for anything synthicate.env doesn't set.
func DefaultSettings() Settings {
	return Settings{AutoplaySource: "auto", Tunnel: true, OpenBrowser: true, Ports: DefaultPorts}
}

// ParseEnv reads KEY=VALUE lines (# comments, optional quotes, Windows line endings).
func ParseEnv(text string) map[string]string {
	out := map[string]string{}
	sc := bufio.NewScanner(strings.NewReader(text))
	for sc.Scan() {
		line := strings.TrimSpace(strings.TrimSuffix(sc.Text(), "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		if len(v) >= 2 && (v[0] == '"' && v[len(v)-1] == '"' || v[0] == '\'' && v[len(v)-1] == '\'') {
			v = v[1 : len(v)-1]
		}
		out[k] = v
	}
	return out
}

// LoadSettings reads synthicate.env (missing file: defaults).
func LoadSettings(path string) (Settings, error) {
	s := DefaultSettings()
	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	return applyEnv(s, ParseEnv(string(raw)))
}

func applyEnv(s Settings, env map[string]string) (Settings, error) {
	s.CohostNickname = env["COHOST_NICKNAME"]
	if v := strings.ToLower(env["AUTOPLAY_SOURCE"]); v != "" {
		if v != "auto" && v != "radio" {
			return s, fmt.Errorf(`AUTOPLAY_SOURCE must be "auto" or "radio"`)
		}
		s.AutoplaySource = v
	}
	s.DiscordClientID = env["DISCORD_CLIENT_ID"]
	for key, dst := range map[string]*bool{"TUNNEL": &s.Tunnel, "OPEN_BROWSER": &s.OpenBrowser} {
		if v, ok := env[key]; ok && v != "" {
			b, err := parseBool(v)
			if err != nil {
				return s, fmt.Errorf("%s: %w", key, err)
			}
			*dst = b
		}
	}
	for key, dst := range map[string]*int{"APP_PORT": &s.Ports.App, "MONGO_PORT": &s.Ports.Mongo, "SEARCH_PORT": &s.Ports.Search} {
		if v := env[key]; v != "" {
			n, err := strconv.Atoi(v)
			if err != nil || n < 1 || n > 65535 {
				return s, fmt.Errorf("%s must be a port number (1-65535)", key)
			}
			*dst = n
		}
	}
	return s, nil
}

func parseBool(v string) (bool, error) {
	switch strings.ToLower(v) {
	case "1", "true", "yes", "on":
		return true, nil
	case "0", "false", "no", "off":
		return false, nil
	}
	return false, fmt.Errorf("use on or off, not %q", v)
}

// BusyPorts lists the ports someone else already listens on (e.g. the WSL party).
func BusyPorts(p Ports) []int {
	var busy []int
	for _, port := range []int{p.App, p.Mongo, p.Search} {
		ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
		if err != nil {
			busy = append(busy, port)
			continue
		}
		_ = ln.Close()
	}
	return busy
}
