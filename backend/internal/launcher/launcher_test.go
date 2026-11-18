package launcher

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestParseEnvAndSettings(t *testing.T) {
	env := ParseEnv("# comment\r\nCOHOST_NICKNAME=\"secret name\"\r\nexport DISCORD_CLIENT_ID='123'\nAUTOPLAY_SOURCE=Radio\nTUNNEL=off\nAPP_PORT=9000\nnot a line\n")
	if env["COHOST_NICKNAME"] != "secret name" || env["DISCORD_CLIENT_ID"] != "123" || env["TUNNEL"] != "off" {
		t.Fatalf("env = %v", env)
	}
	s, err := applyEnv(DefaultSettings(), env)
	if err != nil {
		t.Fatal(err)
	}
	if s.CohostNickname != "secret name" || s.AutoplaySource != "radio" || s.Tunnel || !s.OpenBrowser || s.Ports.App != 9000 || s.Ports.Mongo != DefaultPorts.Mongo {
		t.Fatalf("settings = %+v", s)
	}
	for _, bad := range []string{"AUTOPLAY_SOURCE=jazz", "TUNNEL=maybe", "MONGO_PORT=99999", "SEARCH_PORT=x"} {
		if _, err := applyEnv(DefaultSettings(), ParseEnv(bad)); err == nil {
			t.Errorf("%s: want an error", bad)
		}
	}
}

func TestLoadSettingsMissingFileIsDefaults(t *testing.T) {
	s, err := LoadSettings(filepath.Join(t.TempDir(), "nope.env"))
	if err != nil || s.Ports != DefaultPorts || !s.Tunnel || s.AutoplaySource != "auto" {
		t.Fatalf("s=%+v err=%v", s, err)
	}
	if TestPorts.App == DefaultPorts.App || TestPorts.Mongo == DefaultPorts.Mongo || TestPorts.Search == DefaultPorts.Search {
		t.Fatal("test ports must differ from the party's")
	}
}

func TestBusyPorts(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	used := ln.Addr().(*net.TCPAddr).Port
	free := freePort(t)
	busy := BusyPorts(Ports{App: used, Mongo: free, Search: free})
	if len(busy) != 1 || busy[0] != used {
		t.Fatalf("busy = %v, want [%d]", busy, used)
	}
}

func freePort(t *testing.T) int {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port
}

func TestTunnelURLAndState(t *testing.T) {
	log := "2026-11-17T21:00:00Z INF |  https://dame-entity-assigned-maintain.trycloudflare.com  |\nother https://example.com"
	if got := TunnelURL(log); got != "https://dame-entity-assigned-maintain.trycloudflare.com" {
		t.Fatalf("url = %q", got)
	}
	if TunnelURL("starting…") != "" {
		t.Fatal("no URL yet")
	}
	p := filepath.Join(t.TempDir(), "tunnel.json")
	if _, ok := LoadTunnelState(p); ok {
		t.Fatal("missing file")
	}
	want := TunnelState{PID: 42, URL: "https://a-b.trycloudflare.com", Port: 8090}
	if err := SaveTunnelState(p, want); err != nil {
		t.Fatal(err)
	}
	if got, ok := LoadTunnelState(p); !ok || got != want {
		t.Fatalf("state = %+v %v", got, ok)
	}
	_ = os.WriteFile(p, []byte(`{"pid":1,"url":"https://evil.example.com","port":1}`), 0o600)
	if _, ok := LoadTunnelState(p); ok {
		t.Fatal("only trycloudflare links are reused")
	}
}

func TestTunnelAnswers(t *testing.T) {
	for code, want := range map[int]bool{200: true, 502: true, 530: false, 404: false} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(code) }))
		if got := TunnelAnswers(context.Background(), srv.URL); got != want {
			t.Errorf("status %d: got %v", code, got)
		}
		srv.Close()
	}
	if TunnelAnswers(context.Background(), "http://127.0.0.1:1") {
		t.Fatal("unreachable must be dead")
	}
}

func TestChildLifecycle(t *testing.T) {
	job, _ := NewJob()
	defer job.Close()
	logPath := filepath.Join(t.TempDir(), "child.log")
	c, err := StartChild(job, "sleeper", "sh", []string{"-c", "echo hello; echo $SYN_TEST; sleep 30"}, []string{"SYN_TEST=from-env"}, logPath)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	if err := c.WaitReady(context.Background(), 5*time.Second, func(context.Context) bool { n++; return n >= 2 }); err != nil {
		t.Fatal(err)
	}
	if done, _ := c.Exited(); done {
		t.Fatal("should still run")
	}
	start := time.Now()
	c.Stop(func() error { return nil }, 200*time.Millisecond) // ignores the polite ask: killed
	if done, _ := c.Exited(); !done || time.Since(start) > 5*time.Second {
		t.Fatal("Stop must end it")
	}
	raw, _ := os.ReadFile(logPath)
	if !strings.Contains(string(raw), "hello") || !strings.Contains(string(raw), "from-env") {
		t.Fatalf("log = %q", raw)
	}
}

func TestWaitReadyReportsAnEarlyExit(t *testing.T) {
	c, err := StartChild(nil, "quitter", "sh", []string{"-c", "exit 3"}, nil, filepath.Join(t.TempDir(), "q.log"))
	if err != nil {
		t.Fatal(err)
	}
	err = c.WaitReady(context.Background(), 5*time.Second, func(context.Context) bool { return false })
	if !errors.Is(err, ErrExited) {
		t.Fatalf("err = %v", err)
	}
	if done, exitErr := c.Exited(); !done || exitErr == nil {
		t.Fatal("exit status must be reported")
	}
	if _, err := StartChild(nil, "missing", "/no/such/program", nil, nil, filepath.Join(t.TempDir(), "m.log")); err == nil {
		t.Fatal("a missing program must fail to start")
	}
}

func TestDetachedAndProcessIs(t *testing.T) {
	pid, err := StartDetached("sleep", []string{"30"}, filepath.Join(t.TempDir(), "d.log"))
	if err != nil {
		t.Fatal(err)
	}
	// Right after the start the new process may not have switched to its program yet.
	for i := 0; i < 100 && !ProcessIs(pid, "sleep"); i++ {
		time.Sleep(20 * time.Millisecond)
	}
	if !ProcessIs(pid, "sleep") || ProcessIs(pid, "cloudflared") {
		t.Fatalf("ProcessIs(%d) wrong", pid)
	}
	KillPID(pid)
	deadline := time.Now().Add(5 * time.Second)
	for ProcessIs(pid, "sleep") && time.Now().Before(deadline) {
		time.Sleep(50 * time.Millisecond)
	}
	if ProcessIs(pid, "sleep") {
		t.Fatal("KillPID must stop it")
	}
	if ProcessIs(0, "x") || ProcessIs(999999, strconv.Itoa(1)) {
		t.Fatal("unknown pids aren't alive")
	}
}

func TestHTTPOK(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/health" {
			w.WriteHeader(500)
		}
	}))
	defer srv.Close()
	if !HTTPOK(srv.URL+"/health")(context.Background()) || HTTPOK(srv.URL+"/x")(context.Background()) {
		t.Fatal("HTTPOK")
	}
}

func TestRestrictToUser(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "auth")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	f := filepath.Join(dir, "browser.json")
	if err := os.WriteFile(f, []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := RestrictToUser(dir); err != nil {
		t.Fatal(err)
	}
	di, _ := os.Stat(dir)
	fi, _ := os.Stat(f)
	if di.Mode().Perm() != 0o700 || fi.Mode().Perm() != 0o600 {
		t.Fatalf("modes: dir %v file %v", di.Mode().Perm(), fi.Mode().Perm())
	}
}
