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
	h.ServeHTTP(rec, httptest.NewRequest(method, path, nil))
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
	var body map[string]string
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	if rec.Code != 200 || body["publicUrl"] != "https://abc.trycloudflare.com" {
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
