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
}

// Load reads configuration from the environment. MONGO_URI is required.
func Load() (Config, error) {
	var errs []error
	c := Config{
		Port:             str("PORT", "8080"),
		MongoURI:         os.Getenv("MONGO_URI"),
		MongoDB:          str("MONGO_DB", "democrajam"),
		SearchServiceURL: strings.TrimRight(str("SEARCH_SERVICE_URL", "http://localhost:8001"), "/"),
		SearchTimeout:    dur("SEARCH_TIMEOUT", 10*time.Second, &errs),
		SearchCacheTTL:   dur("SEARCH_CACHE_TTL", 2*time.Minute, &errs),
		SearchCacheMax:   integer("SEARCH_CACHE_MAX", 500, &errs),
		RoomTTL:          dur("ROOM_TTL", 12*time.Hour, &errs),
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
