package config

import (
	"fmt"
	"log/slog"
	"strings"
	"testing"
	"time"
)

func TestLoadDefaults(t *testing.T) {
	t.Setenv("MONGO_URI", "mongodb://localhost:27017")
	for _, k := range []string{"PORT", "MONGO_DB", "SEARCH_SERVICE_URL", "SEARCH_TIMEOUT", "SEARCH_CACHE_TTL", "SEARCH_CACHE_MAX", "ROOM_TTL", "LOG_LEVEL",
		"ALLOWED_ORIGINS", "HOST_GRACE", "ROOM_IDLE_UNLOAD", "MAX_CLIENTS_PER_ROOM", "AUTOPLAY_TARGET", "CATALOG_ENFORCE", "STATIC_DIR", "PUBLIC_URL"} {
		t.Setenv(k, "")
	}
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.Port != "8080" || c.MongoDB != "democrajam" || c.SearchServiceURL != "http://localhost:8001" ||
		c.SearchTimeout != 10*time.Second || c.SearchCacheTTL != 2*time.Minute || c.SearchCacheMax != 500 ||
		c.RoomTTL != 12*time.Hour || c.LogLevel != slog.LevelInfo ||
		c.AllowedOrigins != nil || c.HostGrace != 3*time.Second || c.RoomIdleUnload != 2*time.Minute ||
		c.MaxClientsPerRoom != 100 || c.AutoplayTarget != 10 || !c.CatalogEnforce || c.StaticDir != "" || c.PublicURL != "" {
		t.Errorf("unexpected defaults: %+v", c)
	}
}

func TestLoadOverridesAndErrors(t *testing.T) {
	t.Setenv("MONGO_URI", "mongodb://x")
	t.Setenv("SEARCH_SERVICE_URL", "http://search:8000/")
	t.Setenv("ROOM_TTL", "30m")
	t.Setenv("LOG_LEVEL", "debug")
	t.Setenv("ALLOWED_ORIGINS", " https://jam.example.com/ , http://localhost:5173,")
	t.Setenv("STATIC_DIR", "../frontend/dist")
	t.Setenv("PUBLIC_URL", "https://abc.trycloudflare.com/")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.SearchServiceURL != "http://search:8000" || c.RoomTTL != 30*time.Minute || c.LogLevel != slog.LevelDebug {
		t.Errorf("overrides not applied: %+v", c)
	}
	if c.StaticDir != "../frontend/dist" || c.PublicURL != "https://abc.trycloudflare.com" {
		t.Errorf("party settings: %q %q", c.StaticDir, c.PublicURL)
	}
	if fmt.Sprint(c.AllowedOrigins) != "[https://jam.example.com http://localhost:5173]" {
		t.Errorf("AllowedOrigins = %q", c.AllowedOrigins)
	}

	t.Setenv("MONGO_URI", "")
	t.Setenv("ROOM_TTL", "soon")
	t.Setenv("SEARCH_CACHE_MAX", "lots")
	_, err = Load()
	if err == nil {
		t.Fatal("expected errors")
	}
	for _, want := range []string{"MONGO_URI is required", "ROOM_TTL", "SEARCH_CACHE_MAX"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error %q missing %q", err, want)
		}
	}
}
