// Command synthicate is the standalone Windows app (Synthicate.exe): double-click it and the whole
// party runs from its folder, with no WSL or Docker:
//
//	Synthicate.exe                 start the party (Ctrl-C or closing the window stops it)
//	Synthicate.exe connect         save a YouTube Music login (personal autoplay, likes)
//	Synthicate.exe disconnect      forget it
//	Synthicate.exe --check         self-check on spare ports (used by scripts/build-exe.sh)
//
// The folder (built by scripts/build-exe.sh) holds bin\mongod.exe, bin\cloudflared.exe,
// bin\search\synthicate-search.exe, synthicate.env (settings), data\, auth\ and logs\.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"

	"github.com/Erickln/Synthicate/backend/internal/api"
	"github.com/Erickln/Synthicate/backend/internal/config"
	"github.com/Erickln/Synthicate/backend/internal/launcher"
	"github.com/Erickln/Synthicate/backend/internal/presence"
	"github.com/Erickln/Synthicate/backend/internal/server"
	"github.com/Erickln/Synthicate/backend/internal/store"
	"github.com/Erickln/Synthicate/backend/internal/webui"
)

func main() { os.Exit(run()) }

type app struct {
	home  string // the folder Synthicate.exe lives in
	opts  options
	set   launcher.Settings
	job   *launcher.Job
	mongo *launcher.Child
	srch  *launcher.Child
}

type options struct {
	instance            string
	check               bool
	noTunnel, newTunnel bool
	stopTunnel          bool
	noOpen, noPresence  bool
}

func say(format string, a ...any) { fmt.Printf("[synthicate] "+format+"\n", a...) }
func warn(format string, a ...any) {
	fmt.Printf("[synthicate] WARNING: "+format+"\n", a...)
}

func run() int {
	var o options
	fs := flag.NewFlagSet("Synthicate", flag.ContinueOnError)
	fs.StringVar(&o.instance, "instance", "", `"test": spare ports and separate data (never collides with a running party)`)
	fs.BoolVar(&o.check, "check", false, "start on spare ports, check the app works, stop (build self-check)")
	fs.BoolVar(&o.noTunnel, "no-tunnel", false, "no public link (this PC / network only)")
	fs.BoolVar(&o.newTunnel, "new-tunnel", false, "open a new public link instead of reusing the last one")
	fs.BoolVar(&o.stopTunnel, "stop-tunnel", false, "close the public link that stays open between parties, then exit")
	fs.BoolVar(&o.noOpen, "no-open", false, "don't open the Host page in the browser")
	fs.BoolVar(&o.noPresence, "no-presence", false, "no Discord status")
	args := os.Args[1:]
	sub := ""
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		sub, args = args[0], args[1:]
	}
	if err := fs.Parse(args); err != nil {
		return 2
	}
	exe, err := os.Executable()
	if err != nil {
		say("can't find my own folder: %v", err)
		return 1
	}
	a := &app{home: filepath.Dir(exe), opts: o}
	if h := os.Getenv("SYNTHICATE_HOME"); h != "" { // development: a folder laid out like the app
		a.home = h
	}
	// Double-clicked: keep the window open on errors so the message can be read.
	pause := sub == "" && !o.check && os.Getenv("SYNTHICATE_NO_PAUSE") == ""
	code := 0
	switch sub {
	case "connect":
		code = a.connect()
	case "disconnect":
		code = a.disconnect()
	case "":
		if o.stopTunnel {
			a.stopTunnel()
			return 0
		}
		code = a.party()
	default:
		say("unknown command %q (use: connect, disconnect, or no command to start the party)", sub)
		code = 2
	}
	if code != 0 && pause {
		fmt.Print("\nPress Enter to close this window.")
		_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
	}
	return code
}

func (a *app) path(parts ...string) string {
	return filepath.Join(append([]string{a.home}, parts...)...)
}
func (a *app) bin(name string) string { return a.path("bin", name+launcher.ExeSuffix) }
func (a *app) searchBin() string {
	return a.path("bin", "search", "synthicate-search"+launcher.ExeSuffix)
}
func (a *app) authFile() string { return a.path("auth", "browser.json") }

// ---- connect / disconnect ---------------------------------------------------------------------

func (a *app) connect() int {
	if err := os.MkdirAll(a.path("auth"), 0o700); err != nil {
		say("%v", err)
		return 1
	}
	cmd := exec.Command(a.searchBin(), "connect", a.authFile())
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		say("the login wasn't saved.")
		return 1
	}
	if err := launcher.RestrictToUser(a.path("auth")); err != nil {
		warn("couldn't make the login private to your Windows user: %v", err)
	}
	say("connected. Start Synthicate.exe again: autoplay now follows your account.")
	return 0
}

func (a *app) disconnect() int {
	if err := os.Remove(a.authFile()); err != nil && !os.IsNotExist(err) {
		say("%v", err)
		return 1
	}
	say("disconnected. Autoplay uses song radio again (restart the party).")
	return 0
}

// ---- the party --------------------------------------------------------------------------------

func (a *app) party() int {
	set, err := launcher.LoadSettings(a.path("synthicate.env"))
	if err != nil {
		say("synthicate.env: %v", err)
		return 1
	}
	dataName := "db"
	if a.opts.instance == "test" || a.opts.check {
		set.Ports = launcher.TestPorts
		dataName = "test-db"
		set.OpenBrowser = false
	}
	if a.opts.check {
		set.Tunnel, set.DiscordClientID = false, ""
	}
	if a.opts.noTunnel {
		set.Tunnel = false
	}
	if a.opts.noOpen {
		set.OpenBrowser = false
	}
	if a.opts.noPresence {
		set.DiscordClientID = ""
	}
	a.set = set
	if n := len([]rune(set.CohostNickname)); n > 0 && n < server.MinCohostSecret {
		warn("COHOST_NICKNAME in synthicate.env is short. It works like a password: use %d or more characters.", server.MinCohostSecret)
	}
	for _, need := range []string{a.bin("mongod"), a.searchBin()} {
		if _, err := os.Stat(need); err != nil {
			say("missing %s. Rebuild the app with ./scripts/build-exe.sh.", need)
			return 1
		}
	}
	if webui.FS() == nil {
		say("this build has no web app inside (build it with ./scripts/build-exe.sh).")
		return 1
	}
	if busy := launcher.BusyPorts(set.Ports); len(busy) > 0 {
		say("port(s) %v are already in use. Is a party already running (the WSL ./scripts/party.sh, or another Synthicate.exe)? Stop it first.", busy)
		return 1
	}
	for _, d := range []string{a.path("data", dataName), a.path("logs")} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			say("%v", err)
			return 1
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if a.job, err = launcher.NewJob(); err != nil {
		say("can't set up process control: %v", err)
		return 1
	}
	defer a.job.Close() // kills any helper still running, whatever happens
	defer a.stopHelpers()

	if err := a.startDatabase(ctx, a.path("data", dataName)); err != nil {
		say("database: %v (log: %s)", err, a.path("logs", "mongod.log"))
		return 1
	}
	if err := a.startSearch(ctx); err != nil {
		say("search service: %v (log: %s)", err, a.path("logs", "search.log"))
		return 1
	}
	say("database and search service started")
	a.reportAccount(ctx)

	publicURL := ""
	if set.Tunnel {
		publicURL = a.tunnel(ctx)
	}

	srvCtx, stopServer := context.WithCancel(context.Background())
	defer stopServer()
	srvErr := make(chan error, 1)
	if err := a.startServer(srvCtx, publicURL, srvErr); err != nil {
		say("server: %v (log: %s)", err, a.path("logs", "server.log"))
		return 1
	}
	appURL := fmt.Sprintf("http://localhost:%d", set.Ports.App)

	if a.opts.check {
		ok := a.selfCheck(ctx, appURL)
		stopServer()
		<-srvErr
		a.stopHelpers()
		_ = os.RemoveAll(a.path("data", dataName))
		if ok {
			say("self-check passed")
			return 0
		}
		return 1
	}

	if publicURL != "" {
		say("waiting for the public link to go live…")
		if !waitPublic(ctx, publicURL, 60*time.Second) {
			warn("the public link isn't reachable yet; it usually comes up within a minute.")
		}
	}
	presenceDone := make(chan struct{})
	presenceCtx, stopPresence := context.WithCancel(context.Background())
	if set.DiscordClientID != "" {
		go func() {
			defer close(presenceDone)
			a.runPresence(presenceCtx, appURL)
		}()
		say("Discord status: on (log: %s)", a.path("logs", "presence.log"))
	} else {
		close(presenceDone)
		if a.opts.noPresence {
			say("Discord status: off (--no-presence)")
		} else {
			say("Discord status: off (set DISCORD_CLIENT_ID in synthicate.env to turn it on)")
		}
	}

	fmt.Println()
	fmt.Println("  🎉 Synthicate party is running")
	fmt.Println()
	fmt.Printf("  Host (open on this PC, signed in to YouTube Premium):  %s/host\n", appURL)
	if publicURL != "" {
		fmt.Printf("  Friends join at:  %s   (the QR code on the Host screen points here)\n", publicURL)
	} else {
		fmt.Println("  No public link (TUNNEL=off or --no-tunnel): only this PC can join.")
	}
	fmt.Println()
	fmt.Println("  Press Ctrl-C (or close this window) to stop. Logs:", a.path("logs"))
	fmt.Println()
	if set.OpenBrowser {
		_ = launcher.OpenBrowser(appURL + "/host")
	}

	code := 0
	select {
	case <-ctx.Done():
		say("stopping…")
	case err := <-srvErr:
		say("the server stopped: %v (log: %s)", err, a.path("logs", "server.log"))
		code = 1
	case <-a.mongo.Done():
		say("the database stopped unexpectedly (log: %s)", a.path("logs", "mongod.log"))
		code = 1
	case <-a.srch.Done():
		say("the search service stopped unexpectedly (log: %s)", a.path("logs", "search.log"))
		code = 1
	}
	stopPresence() // clears the Discord status
	stopServer()   // saves the rooms; guests reconnect when the party starts again
	select {
	case <-srvErr:
	case <-time.After(10 * time.Second):
	}
	select {
	case <-presenceDone:
	case <-time.After(2 * time.Second):
	}
	a.stopHelpers()
	if publicURL != "" {
		say("stopped. The public link stays open for next time (Synthicate.exe --stop-tunnel closes it).")
	} else {
		say("stopped.")
	}
	return code
}

func mongoURI(port int) string { return "mongodb://127.0.0.1:" + strconv.Itoa(port) }

func (a *app) startDatabase(ctx context.Context, dbPath string) error {
	p := a.set.Ports.Mongo
	args := []string{"--dbpath", dbPath, "--port", strconv.Itoa(p), "--bind_ip", "127.0.0.1", "--logpath", a.path("logs", "mongod.log"), "--logappend"}
	c, err := launcher.StartChild(a.job, "the database", a.bin("mongod"), args, nil, a.path("logs", "mongod.out.log"))
	if err != nil {
		return err
	}
	a.mongo = c
	return c.WaitReady(ctx, 60*time.Second, func(ctx context.Context) bool {
		cctx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		client, err := store.Connect(cctx, mongoURI(p))
		if err != nil {
			return false
		}
		_ = client.Disconnect(context.Background())
		return true
	})
}

func (a *app) startSearch(ctx context.Context) error {
	p := a.set.Ports.Search
	env := []string{"LOG_LEVEL=info"}
	if _, err := os.Stat(a.authFile()); err == nil {
		env = append(env, "YTM_AUTH_FILE="+a.authFile())
	}
	c, err := launcher.StartChild(a.job, "the search service", a.searchBin(), []string{"serve", "--port", strconv.Itoa(p)}, env, a.path("logs", "search.log"))
	if err != nil {
		return err
	}
	a.srch = c
	// The first start after an install can be slow (Windows scans the new files).
	return c.WaitReady(ctx, 120*time.Second, launcher.HTTPOK(fmt.Sprintf("http://127.0.0.1:%d/health", p)))
}

func (a *app) stopHelpers() {
	if a.srch != nil {
		a.srch.Stop(nil, 0)
	}
	if a.mongo != nil {
		a.mongo.Stop(func() error {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			client, err := store.Connect(ctx, mongoURI(a.set.Ports.Mongo))
			if err != nil {
				return err
			}
			defer func() { _ = client.Disconnect(context.Background()) }()
			// The reply never comes (the server goes away), so the error is expected.
			_ = client.Database("admin").RunCommand(ctx, bson.D{{Key: "shutdown", Value: 1}}).Err()
			return nil
		}, 15*time.Second)
	}
}

// reportAccount says whether the YouTube Music login works (it expires now and then).
func (a *app) reportAccount(ctx context.Context) {
	if _, err := os.Stat(a.authFile()); err != nil {
		say("YouTube Music account: not connected (Synthicate.exe connect: autoplay from your own taste)")
		return
	}
	// The login is like a password: keep it readable by this Windows user only (also fixes copies
	// made before this was done).
	if err := launcher.RestrictToUser(a.path("auth")); err != nil {
		warn("couldn't make the saved login private to your Windows user: %v", err)
	}
	var body struct{ Connected, Valid bool }
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d/account", a.set.Ports.Search), nil)
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err == nil {
		defer resp.Body.Close()
		err = json.NewDecoder(resp.Body).Decode(&body)
	}
	switch {
	case err != nil:
		warn("couldn't check the YouTube Music login: %v", err)
	case body.Valid:
		say("YouTube Music account: connected")
	default:
		warn("the YouTube Music login expired. Run: Synthicate.exe connect   (likes and personal autoplay need it)")
	}
}

// ---- public link ------------------------------------------------------------------------------

func (a *app) tunnelFile() string { return a.path("data", "tunnel.json") }

func (a *app) stopTunnel() {
	if t, ok := launcher.LoadTunnelState(a.tunnelFile()); ok && launcher.ProcessIs(t.PID, "cloudflared") {
		launcher.KillPID(t.PID)
		say("public link closed")
	} else {
		say("no public link was open")
	}
	_ = os.Remove(a.tunnelFile())
}

// tunnel reuses last time's public link when it still works, else opens a new one ("" on failure:
// the party then runs local-only).
func (a *app) tunnel(ctx context.Context) string {
	bin := a.bin("cloudflared")
	if _, err := os.Stat(bin); err != nil {
		warn("missing %s: no public link", bin)
		return ""
	}
	if t, ok := launcher.LoadTunnelState(a.tunnelFile()); ok {
		alive := launcher.ProcessIs(t.PID, "cloudflared")
		if alive && !a.opts.newTunnel && t.Port == a.set.Ports.App && launcher.TunnelAnswers(ctx, t.URL) {
			say("reusing the public link from last time")
			return t.URL
		}
		if alive {
			launcher.KillPID(t.PID)
		}
		_ = os.Remove(a.tunnelFile())
	}
	say("opening a Cloudflare quick tunnel…")
	logPath := a.path("logs", "cloudflared.log")
	pid, err := launcher.StartDetached(bin, []string{"tunnel", "--no-autoupdate", "--url", fmt.Sprintf("http://localhost:%d", a.set.Ports.App)}, logPath)
	if err != nil {
		warn("couldn't start the tunnel: %v (no public link)", err)
		return ""
	}
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		raw, _ := os.ReadFile(logPath)
		if u := launcher.TunnelURL(string(raw)); u != "" {
			_ = launcher.SaveTunnelState(a.tunnelFile(), launcher.TunnelState{PID: pid, URL: u, Port: a.set.Ports.App})
			return u
		}
		if !launcher.ProcessIs(pid, "cloudflared") {
			break
		}
		select {
		case <-ctx.Done():
			return ""
		case <-time.After(500 * time.Millisecond):
		}
	}
	launcher.KillPID(pid)
	warn("couldn't get a public link (see %s); the party runs local-only", logPath)
	return ""
}

func waitPublic(ctx context.Context, publicURL string, timeout time.Duration) bool {
	check := launcher.HTTPOK(publicURL + "/api/health")
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if check(ctx) {
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(time.Second):
		}
	}
	return false
}

// ---- server -----------------------------------------------------------------------------------

func (a *app) startServer(ctx context.Context, publicURL string, errCh chan error) error {
	p := a.set.Ports
	origins := fmt.Sprintf("http://localhost:%d,http://127.0.0.1:%d", p.App, p.App)
	if publicURL != "" {
		origins = publicURL + "," + origins
	}
	env := map[string]string{
		"PORT": strconv.Itoa(p.App), "BIND_ADDR": "127.0.0.1", "HOST_ONLY_ROOMS": "1",
		"MONGO_URI": mongoURI(p.Mongo), "MONGO_DB": "synthicate",
		"SEARCH_SERVICE_URL": fmt.Sprintf("http://127.0.0.1:%d", p.Search),
		"PUBLIC_URL":         publicURL, "ALLOWED_ORIGINS": origins,
		"COHOST_NICKNAME": a.set.CohostNickname, "AUTOPLAY_SOURCE": a.set.AutoplaySource,
		"STATIC_DIR": "", "LOG_LEVEL": "info",
	}
	for k, v := range env {
		_ = os.Setenv(k, v)
	}
	cfg, err := config.Load()
	if err != nil {
		return err
	}
	logf, err := os.OpenFile(a.path("logs", "server.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	logger := slog.New(slog.NewJSONHandler(logf, &slog.HandlerOptions{Level: cfg.LogLevel}))
	listening := make(chan struct{})
	go func() {
		err := server.Run(ctx, cfg, logger, server.Options{
			Static:      api.StaticHandlerFS(webui.FS()),
			OnListening: func() { close(listening) },
		})
		_ = logf.Close()
		if err == nil {
			err = errors.New("stopped")
		}
		errCh <- err
	}()
	select {
	case <-listening:
	case err := <-errCh:
		errCh <- err // let the caller see it too
		return err
	case <-time.After(60 * time.Second):
		return errors.New("didn't start within 60 s")
	}
	appURL := fmt.Sprintf("http://127.0.0.1:%d/api/health", p.App)
	ready := launcher.HTTPOK(appURL)
	for i := 0; i < 100 && !ready(ctx); i++ {
		time.Sleep(200 * time.Millisecond)
	}
	return nil
}

// ---- Discord status ---------------------------------------------------------------------------

func (a *app) runPresence(ctx context.Context, appURL string) {
	logf, err := os.OpenFile(a.path("logs", "presence.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return
	}
	defer logf.Close()
	logfn := func(format string, args ...any) {
		_, _ = fmt.Fprintf(logf, time.Now().Format("15:04:05 ")+format+"\n", args...)
	}
	updates := make(chan presence.Snapshot, 4)
	go presence.Poll(ctx, appURL, 3*time.Second, updates)
	presence.Run(ctx, presence.NewClient(strings.TrimSpace(a.set.DiscordClientID)), updates, logfn)
}

// ---- self-check -------------------------------------------------------------------------------

var assetRe = regexp.MustCompile(`/assets/[A-Za-z0-9._-]+\.js`)

// selfCheck verifies the built app end to end: the page and its code load, the API answers, and a
// real YouTube Music search comes back through the server.
func (a *app) selfCheck(ctx context.Context, appURL string) bool {
	client := &http.Client{Timeout: 30 * time.Second}
	var lastHeader http.Header
	get := func(path string) (int, string, error) {
		req, _ := http.NewRequestWithContext(ctx, http.MethodGet, appURL+path, nil)
		resp, err := client.Do(req)
		if err != nil {
			return 0, "", err
		}
		defer resp.Body.Close()
		lastHeader = resp.Header
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		return resp.StatusCode, string(b), nil
	}
	ok := true
	check := func(name string, pass bool, detail string) {
		mark := "PASS"
		if !pass {
			mark, ok = "FAIL", false
		}
		fmt.Printf("  %s %s %s\n", mark, name, detail)
	}
	code, body, err := get("/api/health")
	check("server health", err == nil && code == 200, fmt.Sprintf("(%d %v)", code, err))
	code, body, err = get("/host")
	check("Host page", err == nil && code == 200 && strings.Contains(body, `id="root"`), fmt.Sprintf("(%d)", code))
	check("security headers (CSP, Permissions-Policy)", lastHeader != nil && strings.Contains(lastHeader.Get("Content-Security-Policy"), "frame-ancestors 'none'") && lastHeader.Get("Permissions-Policy") != "", "")
	asset := assetRe.FindString(body)
	code, _, err = get(asset)
	check("app code", asset != "" && err == nil && code == 200, asset)
	code, body, err = get("/api/search?q=" + url.QueryEscape("daft punk"))
	var songs []map[string]any
	_ = json.Unmarshal([]byte(body), &songs)
	check("YouTube Music search through the server", err == nil && code == 200 && len(songs) > 0, fmt.Sprintf("(%d songs)", len(songs)))
	return ok
}
