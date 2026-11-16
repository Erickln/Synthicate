package search

import (
	"sync"
	"time"

	"github.com/Erickln/Synthicate/backend/internal/room"
)

// Catalog remembers every song the server got from YouTube Music (search and radio results).
// add_song only accepts songs found here and uses this trusted metadata, so clients can't queue
// arbitrary YouTube videos or spoof titles/durations.
type Catalog struct {
	mu      sync.Mutex
	ttl     time.Duration
	max     int
	entries map[string]catalogEntry
	now     func() time.Time
}

type catalogEntry struct {
	song    room.Song
	expires time.Time
}

func NewCatalog(ttl time.Duration, max int) *Catalog {
	return &Catalog{ttl: ttl, max: max, entries: map[string]catalogEntry{}, now: time.Now}
}

// Record remembers songs (refreshing their expiry).
func (c *Catalog) Record(songs []room.Song) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	for _, s := range songs {
		if _, ok := c.entries[s.VideoID]; !ok && len(c.entries) >= c.max {
			c.evictLocked(now)
		}
		c.entries[s.VideoID] = catalogEntry{song: s, expires: now.Add(c.ttl)}
	}
}

// Lookup returns the catalog song for a videoId, if known and not expired.
func (c *Catalog) Lookup(videoID string) (room.Song, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.entries[videoID]
	if !ok || c.now().After(e.expires) {
		return room.Song{}, false
	}
	return e.song, true
}

// evictLocked drops expired entries, then (if still full) the one closest to expiry.
func (c *Catalog) evictLocked(now time.Time) {
	var oldestKey string
	var oldest time.Time
	for k, e := range c.entries {
		if now.After(e.expires) {
			delete(c.entries, k)
			continue
		}
		if oldestKey == "" || e.expires.Before(oldest) {
			oldestKey, oldest = k, e.expires
		}
	}
	if len(c.entries) >= c.max && oldestKey != "" {
		delete(c.entries, oldestKey)
	}
}
