package api

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Erickln/Synthicate/backend/internal/room"
)

func newStaticRouter(t *testing.T) http.Handler {
	t.Helper()
	dir := t.TempDir()
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(filepath.Join(dir, "assets"), 0o755))
	must(os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html>app</html>"), 0o644))
	must(os.WriteFile(filepath.Join(dir, "favicon.svg"), []byte("<svg/>"), 0o644))
	must(os.WriteFile(filepath.Join(dir, "assets", "index-abc123.js"), []byte("console.log(1)"), 0o644))
	// A secret next to (outside) the static dir must never be reachable.
	must(os.WriteFile(filepath.Join(filepath.Dir(dir), "secret.txt"), []byte("nope"), 0o644))

	static, err := StaticHandler(dir)
	must(err)
	e := newEnv(t)
	return NewRouter(Deps{
		Rooms: e.rooms, Search: e.search, PingMongo: func(context.Context) error { return nil },
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)), Static: static, PublicURL: "https://abc.trycloudflare.com",
	})
}

func get(h http.Handler, method, path string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(method, path, nil)
	req.Host = "localhost:8090" // the host page's own address (party mode allows only known hosts)
	h.ServeHTTP(rec, req)
	return rec
}

func TestStaticServesFilesWithCacheHeaders(t *testing.T) {
	h := newStaticRouter(t)
	rec := get(h, "GET", "/assets/index-abc123.js")
	if rec.Code != 200 || rec.Body.String() != "console.log(1)" || !strings.Contains(rec.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("asset: %d %q cache=%q", rec.Code, rec.Body, rec.Header().Get("Cache-Control"))
	}
	rec = get(h, "GET", "/favicon.svg")
	if rec.Code != 200 || rec.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("favicon: %d cache=%q", rec.Code, rec.Header().Get("Cache-Control"))
	}
	rec = get(h, "GET", "/")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "app") || rec.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("root: %d %q", rec.Code, rec.Body)
	}
}

func TestStaticSPAFallback(t *testing.T) {
	h := newStaticRouter(t)
	for _, p := range []string{"/join/ABCD", "/host/K7RM", "/some/deep/route"} {
		if rec := get(h, "GET", p); rec.Code != 200 || !strings.Contains(rec.Body.String(), "app") {
			t.Errorf("%s: %d %q", p, rec.Code, rec.Body)
		}
	}
	if rec := get(h, "HEAD", "/join/ABCD"); rec.Code != 200 {
		t.Errorf("HEAD fallback: %d", rec.Code)
	}
	// Missing files with an extension must 404, not return HTML as JS.
	if rec := get(h, "GET", "/assets/old-999.js"); rec.Code != 404 {
		t.Errorf("stale asset: %d", rec.Code)
	}
}

func TestStaticDoesNotShadowAPIOrEscapeDir(t *testing.T) {
	h := newStaticRouter(t)
	rec := get(h, "GET", "/api/nope")
	if rec.Code != 404 || !strings.Contains(rec.Body.String(), `"not_found"`) {
		t.Fatalf("/api/nope: %d %q", rec.Code, rec.Body)
	}
	if rec := get(h, "GET", "/api/health"); rec.Code != 200 {
		t.Fatalf("/api/health: %d", rec.Code)
	}
	for _, p := range []string{"/../secret.txt", "/assets/../../secret.txt", "/%2e%2e/secret.txt"} {
		if rec := get(h, "GET", p); strings.Contains(rec.Body.String(), "nope") {
			t.Errorf("%s escaped the static dir", p)
		}
	}
	if rec := get(h, "POST", "/join/ABCD"); rec.Code != 405 {
		t.Errorf("POST to SPA route: %d", rec.Code)
	}
}

func TestStaticRequiresIndex(t *testing.T) {
	if _, err := StaticHandler(t.TempDir()); err == nil {
		t.Fatal("expected an error for a dir without index.html")
	}
}

func TestConfigEndpoint(t *testing.T) {
	h := newStaticRouter(t)
	rec := get(h, "GET", "/api/config")
	var body map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	if rec.Code != 200 || body["publicUrl"] != "https://abc.trycloudflare.com" || body["canCreateRoom"] != true {
		t.Fatalf("config: %d %v", rec.Code, body)
	}
	// Without party settings: empty publicUrl, unknown routes stay JSON 404.
	e := newEnv(t)
	if rec := get(e.h, "GET", "/api/config"); !strings.Contains(rec.Body.String(), `"publicUrl":""`) {
		t.Errorf("dev config: %q", rec.Body)
	}
	if rec := get(e.h, "GET", "/join/ABCD"); rec.Code != 404 {
		t.Errorf("dev mode should not serve the SPA: %d", rec.Code)
	}
}

func TestHostOnlyRooms(t *testing.T) {
	e := newEnv(t)
	h := NewRouter(Deps{
		Rooms: e.rooms, Search: e.search, PingMongo: func(context.Context) error { return nil },
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)), HostOnlyRooms: true,
	})
	req := func(method, path string, hdr map[string]string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, nil)
		r.Host = "localhost:8090"
		for k, v := range hdr {
			r.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec
	}
	tunnel := map[string]string{"CF-Connecting-IP": "203.0.113.7"}
	if rec := req("POST", "/api/rooms", nil); rec.Code != 201 {
		t.Fatalf("local create: %d", rec.Code)
	}
	if rec := req("POST", "/api/rooms", tunnel); rec.Code != 403 || !strings.Contains(rec.Body.String(), `"forbidden"`) {
		t.Fatalf("tunnel create: %d %s", rec.Code, rec.Body)
	}
	if rec := req("POST", "/api/rooms", map[string]string{"X-Forwarded-For": "1.2.3.4"}); rec.Code != 403 {
		t.Fatalf("forwarded create: %d", rec.Code)
	}
	if rec := req("GET", "/api/config", tunnel); !strings.Contains(rec.Body.String(), `"canCreateRoom":false`) {
		t.Fatalf("tunnel config: %s", rec.Body)
	}
	if rec := req("GET", "/api/config", nil); !strings.Contains(rec.Body.String(), `"canCreateRoom":true`) || rec.Header().Get("X-Frame-Options") != "DENY" || rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("local config/headers: %s %v", rec.Body, rec.Header())
	}
	// Without the setting, tunnel visitors may create rooms (plain dev/server use).
	if rec := get(e.h, "GET", "/api/config"); !strings.Contains(rec.Body.String(), `"canCreateRoom":true`) {
		t.Fatalf("default config: %s", rec.Body)
	}
}

type fakeSessions struct {
	code   string
	claims int
}

func (f *fakeSessions) ActiveCode(context.Context) (string, error) {
	if f.code == "" {
		return "", room.ErrNotFound
	}
	return f.code, nil
}

func (f *fakeSessions) ClaimHost(context.Context) (string, string, error) {
	f.claims++
	if f.code == "" {
		f.code = "K7RM"
	}
	return f.code, "tok-123", nil
}

func TestSessionEndpoints(t *testing.T) {
	e := newEnv(t)
	fs := &fakeSessions{}
	h := NewRouter(Deps{
		Rooms: e.rooms, Search: e.search, PingMongo: func(context.Context) error { return nil },
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)), Sessions: fs, HostOnlyRooms: true,
		CreateLimiter: NewRateLimiter(time.Hour, 2),
	})
	if rec := get(h, "GET", "/api/session"); rec.Code != 404 || !strings.Contains(rec.Body.String(), "no_session") {
		t.Fatalf("no session: %d %s", rec.Code, rec.Body)
	}
	rec := get(h, "POST", "/api/session/host")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"hostToken":"tok-123"`) || !strings.Contains(rec.Body.String(), `"code":"K7RM"`) {
		t.Fatalf("claim: %d %s", rec.Code, rec.Body)
	}
	if rec := get(h, "GET", "/api/session"); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"code":"K7RM"`) {
		t.Fatalf("active: %d %s", rec.Code, rec.Body)
	}
	r := httptest.NewRequest("POST", "/api/session/host", nil)
	r.Host = "localhost:8090" // (the tunnel's host name is allowed when PUBLIC_URL is set)
	r.Header.Set("CF-Connecting-IP", "203.0.113.9")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	if rec.Code != 403 || fs.claims != 1 {
		t.Fatalf("tunnel claim: %d (claims=%d)", rec.Code, fs.claims)
	}
	// Refreshing the host page many times never hits a rate limit.
	for i := 0; i < 20; i++ {
		if rec := get(h, "POST", "/api/session/host"); rec.Code != 200 {
			t.Fatalf("claim %d: %d", i, rec.Code)
		}
	}
}

func TestPartyModeRefusesUnknownHostsAndCrossSitePosts(t *testing.T) {
	e := newEnv(t)
	fs := &fakeSessions{}
	h := NewRouter(Deps{
		Rooms: e.rooms, Search: e.search, PingMongo: func(context.Context) error { return nil },
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)), Sessions: fs, HostOnlyRooms: true,
		PublicURL: "https://abc-def.trycloudflare.com", AllowedOrigins: []string{"https://abc-def.trycloudflare.com", "http://localhost:8090", "http://172.20.1.5:8090"},
		AllowedHosts: []string{"party.example.org"},
	})
	do := func(method, host, path string, hdr map[string]string) int {
		r := httptest.NewRequest(method, path, nil)
		r.Host = host
		for k, v := range hdr {
			r.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec.Code
	}
	tunnel := map[string]string{"CF-Connecting-IP": "203.0.113.7"}
	for host, want := range map[string]int{
		"localhost:8090": 200, "127.0.0.1:8090": 200, "[::1]:8090": 200, "172.20.1.5:8090": 200, "party.example.org": 200,
		"evil.example:8090": 421, "localhost.evil.example": 421,
	} {
		if got := do("GET", host, "/api/health", nil); got != want {
			t.Errorf("GET health with Host %q: %d, want %d", host, got, want)
		}
	}
	if got := do("GET", "abc-def.trycloudflare.com", "/api/health", tunnel); got != 200 {
		t.Errorf("through the tunnel: %d", got)
	}
	// DNS rebinding: a page on evil.example whose name now points at 127.0.0.1.
	if got := do("POST", "evil.example:8090", "/api/session/host", map[string]string{"Origin": "http://evil.example:8090"}); got != 421 || fs.claims != 0 {
		t.Fatalf("rebinding claim: %d (claims %d)", got, fs.claims)
	}
	// CSRF: a page elsewhere posting to the real local address.
	for _, hdr := range []map[string]string{{"Origin": "https://evil.example"}, {"Sec-Fetch-Site": "cross-site"}} {
		if got := do("POST", "localhost:8090", "/api/session/host", hdr); got != 403 || fs.claims != 0 {
			t.Fatalf("cross-site claim %v: %d (claims %d)", hdr, got, fs.claims)
		}
		if got := do("POST", "localhost:8090", "/api/rooms", hdr); got != 403 {
			t.Fatalf("cross-site create %v: %d", hdr, got)
		}
	}
	// The host page itself (same origin, or no Origin from a script/CLI) still works.
	for _, hdr := range []map[string]string{{"Origin": "http://localhost:8090", "Sec-Fetch-Site": "same-origin"}, nil} {
		if got := do("POST", "localhost:8090", "/api/session/host", hdr); got != 200 {
			t.Fatalf("own claim %v: %d", hdr, got)
		}
	}
}

func TestHostAllowlistOnlyInPartyMode(t *testing.T) {
	e := newEnv(t)
	r := httptest.NewRequest("GET", "/api/health", nil)
	r.Host = "dev-box.lan:8080"
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, r)
	if rec.Code != 200 {
		t.Fatalf("dev/server mode answers any host: %d", rec.Code)
	}
}

func TestStaticPagesCarryTheSecurityPolicy(t *testing.T) {
	h := newStaticRouter(t)
	for _, path := range []string{"/", "/host", "/assets/index-abc123.js"} {
		rec := get(h, "GET", path)
		csp := rec.Header().Get("Content-Security-Policy")
		if !strings.Contains(csp, "script-src 'self' www.youtube.com") || !strings.Contains(csp, "frame-ancestors 'none'") || !strings.Contains(csp, "object-src 'none'") {
			t.Fatalf("%s: CSP = %q", path, csp)
		}
		if rec.Header().Get("Permissions-Policy") == "" || rec.Header().Get("Referrer-Policy") != "strict-origin-when-cross-origin" {
			t.Fatalf("%s: headers %v", path, rec.Header())
		}
	}
	if rec := get(h, "GET", "/api/health"); rec.Header().Get("Content-Security-Policy") != "" {
		t.Fatal("API responses don't need the page policy")
	}
}
