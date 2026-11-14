package config

import (
	"log/slog"
	"strings"
	"testing"
	"time"
)

func TestLoadDefaults(t *testing.T) {
	t.Setenv("MONGO_URI", "mongodb://localhost:27017")
	for _, k := range []string{"PORT", "MONGO_DB", "SEARCH_SERVICE_URL", "SEARCH_TIMEOUT", "SEARCH_CACHE_TTL", "SEARCH_CACHE_MAX", "ROOM_TTL", "LOG_LEVEL"} {
		t.Setenv(k, "")
	}
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.Port != "8080" || c.MongoDB != "democrajam" || c.SearchServiceURL != "http://localhost:8001" ||
		c.SearchTimeout != 10*time.Second || c.SearchCacheTTL != 2*time.Minute || c.SearchCacheMax != 500 ||
		c.RoomTTL != 12*time.Hour || c.LogLevel != slog.LevelInfo {
		t.Errorf("unexpected defaults: %+v", c)
	}
}

func TestLoadOverridesAndErrors(t *testing.T) {
	t.Setenv("MONGO_URI", "mongodb://x")
	t.Setenv("SEARCH_SERVICE_URL", "http://search:8000/")
	t.Setenv("ROOM_TTL", "30m")
	t.Setenv("LOG_LEVEL", "debug")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.SearchServiceURL != "http://search:8000" || c.RoomTTL != 30*time.Minute || c.LogLevel != slog.LevelDebug {
		t.Errorf("overrides not applied: %+v", c)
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
