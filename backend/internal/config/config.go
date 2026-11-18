// Package config loads typed service configuration from environment variables.
package config

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Port             string
	MongoURI         string
	MongoDB          string
	SearchServiceURL string
	SearchTimeout    time.Duration
	SearchCacheTTL   time.Duration
	SearchCacheMax   int
	RoomTTL          time.Duration
	LogLevel         slog.Level

	// Party mode
	StaticDir string // serve the built SPA from here (empty: API only, as in dev)
	PublicURL string // public base URL shown in the QR / join link (e.g. the quick-tunnel URL)
	BindAddr  string // interface to listen on (empty: all). Party mode uses 127.0.0.1
	// HostOnlyRooms: only requests that did not come through a proxy/tunnel may create rooms.
	HostOnlyRooms bool
	// AllowedHosts: extra host names the party answers to (ALLOWED_HOSTS; loopback, PUBLIC_URL and
	// ALLOWED_ORIGINS hosts are always allowed in party mode).
	AllowedHosts []string

	// WebSocket hub
	AllowedOrigins    []string
	HostGrace         time.Duration
	RoomIdleUnload    time.Duration
	MaxClientsPerRoom int
	AutoplayTarget    int
	CatalogEnforce    bool // add_song only accepts songs the server got from YouTube Music
	// AutoplaySource: "auto" (the connected YouTube Music account's picks, else song radio) or
	// "radio" (always the current song's radio).
	AutoplaySource string
	// CohostNickname: a guest who joins with this nickname gets full host powers (shown as "Host").
	// Empty disables it. Keep it out of git (party.local.env / .env).
	CohostNickname string
}

// Load reads configuration from the environment. MONGO_URI is required.
func Load() (Config, error) {
	var errs []error
	c := Config{
		Port:             str("PORT", "8080"),
		MongoURI:         os.Getenv("MONGO_URI"),
		MongoDB:          str("MONGO_DB", "synthicate"),
		SearchServiceURL: strings.TrimRight(str("SEARCH_SERVICE_URL", "http://localhost:8001"), "/"),
		SearchTimeout:    dur("SEARCH_TIMEOUT", 10*time.Second, &errs),
		SearchCacheTTL:   dur("SEARCH_CACHE_TTL", 2*time.Minute, &errs),
		SearchCacheMax:   integer("SEARCH_CACHE_MAX", 500, &errs),
		RoomTTL:          dur("ROOM_TTL", 12*time.Hour, &errs),

		StaticDir:     strings.TrimSpace(os.Getenv("STATIC_DIR")),
		PublicURL:     strings.TrimRight(strings.TrimSpace(os.Getenv("PUBLIC_URL")), "/"),
		BindAddr:      strings.TrimSpace(os.Getenv("BIND_ADDR")),
		HostOnlyRooms: boolean("HOST_ONLY_ROOMS", false),
		AllowedHosts:  list("ALLOWED_HOSTS"),

		AllowedOrigins:    list("ALLOWED_ORIGINS"),
		HostGrace:         dur("HOST_GRACE", 3*time.Second, &errs),
		RoomIdleUnload:    dur("ROOM_IDLE_UNLOAD", 2*time.Minute, &errs),
		MaxClientsPerRoom: integer("MAX_CLIENTS_PER_ROOM", 100, &errs),
		AutoplayTarget:    integer("AUTOPLAY_TARGET", 10, &errs),
		CatalogEnforce:    boolean("CATALOG_ENFORCE", true),
		AutoplaySource:    strings.ToLower(str("AUTOPLAY_SOURCE", "auto")),
		CohostNickname:    strings.TrimSpace(os.Getenv("COHOST_NICKNAME")),
	}
	if c.AutoplaySource != "auto" && c.AutoplaySource != "radio" {
		errs = append(errs, errors.New(`AUTOPLAY_SOURCE must be "auto" or "radio"`))
	}
	if c.MongoURI == "" {
		errs = append(errs, errors.New("MONGO_URI is required"))
	}
	if err := c.LogLevel.UnmarshalText([]byte(str("LOG_LEVEL", "info"))); err != nil {
		errs = append(errs, fmt.Errorf("LOG_LEVEL: %w", err))
	}
	if c.RoomTTL <= 0 {
		errs = append(errs, errors.New("ROOM_TTL must be positive"))
	}
	if c.MaxClientsPerRoom < 1 || c.AutoplayTarget < 1 {
		errs = append(errs, errors.New("MAX_CLIENTS_PER_ROOM and AUTOPLAY_TARGET must be >= 1"))
	}
	if c.SearchCacheMax < 0 {
		errs = append(errs, errors.New("SEARCH_CACHE_MAX must be >= 0"))
	}
	return c, errors.Join(errs...)
}

func str(key, def string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return def
}

// list parses a comma-separated variable, dropping blanks and trailing slashes.
func list(key string) []string {
	var out []string
	for _, p := range strings.Split(os.Getenv(key), ",") {
		if p = strings.TrimRight(strings.TrimSpace(p), "/"); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// boolean parses 1/true/yes/on and 0/false/no/off; anything else (or unset) gives def.
func boolean(key string, def bool) bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(key))) {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	}
	return def
}

func dur(key string, def time.Duration, errs *[]error) time.Duration {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		*errs = append(*errs, fmt.Errorf("%s: %w", key, err))
		return def
	}
	return d
}

func integer(key string, def int, errs *[]error) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		*errs = append(*errs, fmt.Errorf("%s: %w", key, err))
		return def
	}
	return n
}
