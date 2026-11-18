package hub

import (
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// Per-person (client IP) WebSocket limits for visitors who come through the tunnel. They stop one
// person from filling the room with fake guests, and from trying secret co-host names quickly
// (every join and rename is a new connection). The host PC (direct requests) is never limited.
var (
	connRateEvery = 3 * time.Second // after the burst, one new connection every 3 s
	connBurst     = 10
	connMaxPerIP  = 12 // open at once: a household on one Wi-Fi shares an address
	connIdleTTL   = 10 * time.Minute
)

type connGuard struct {
	mu        sync.Mutex
	perIP     map[string]*ipConns
	lastSweep time.Time
}

type ipConns struct {
	lim      *rate.Limiter
	open     int
	lastSeen time.Time
}

func newConnGuard() *connGuard { return &connGuard{perIP: map[string]*ipConns{}} }

// acquire reserves a connection for ip. It returns "" when allowed (call release when the
// connection ends), else the refusal reason: "rate_limited" or "too_many_connections".
func (g *connGuard) acquire(ip string, now time.Time) string {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.sweepLocked(now)
	e := g.perIP[ip]
	if e == nil {
		e = &ipConns{lim: rate.NewLimiter(rate.Every(connRateEvery), connBurst)}
		g.perIP[ip] = e
	}
	e.lastSeen = now
	if e.open >= connMaxPerIP {
		return "too_many_connections"
	}
	if !e.lim.AllowN(now, 1) {
		return CodeRateLimited
	}
	e.open++
	return ""
}

func (g *connGuard) release(ip string, now time.Time) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if e := g.perIP[ip]; e != nil && e.open > 0 {
		e.open--
		e.lastSeen = now
	}
}

func (g *connGuard) sweepLocked(now time.Time) {
	if now.Sub(g.lastSweep) < connIdleTTL {
		return
	}
	g.lastSweep = now
	for ip, e := range g.perIP {
		if e.open == 0 && now.Sub(e.lastSeen) > connIdleTTL {
			delete(g.perIP, ip)
		}
	}
}
