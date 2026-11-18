// Package httpsec holds the request checks shared by the REST API and the WebSocket hub:
// which origins may talk to the party (cross-site requests, CSRF) and which host names the
// server answers to (DNS rebinding).
package httpsec

import (
	"net"
	"net/http"
	"net/url"
	"strings"
)

// OriginAllowed: requests without an Origin header (non-browser clients) pass. Otherwise the
// origin must be on the allowlist when there is one, else on the same host as the request.
func OriginAllowed(r *http.Request, allowed []string) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	if len(allowed) > 0 {
		for _, o := range allowed {
			if strings.EqualFold(strings.TrimRight(o, "/"), origin) {
				return true
			}
		}
		return false
	}
	u, err := url.Parse(origin)
	return err == nil && strings.EqualFold(u.Host, r.Host)
}

// CrossSite reports a request a browser made from another site (e.g. a page the host has open
// posting to the party): an Origin that isn't allowed, or Sec-Fetch-Site: cross-site.
func CrossSite(r *http.Request, allowed []string) bool {
	return strings.EqualFold(r.Header.Get("Sec-Fetch-Site"), "cross-site") || !OriginAllowed(r, allowed)
}

// Loopback host names, always allowed.
var Loopback = []string{"localhost", "127.0.0.1", "::1"}

// HostName is the host part of a Host header or URL host ("[::1]:8090" → "::1"), lowercased.
func HostName(host string) string {
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	return strings.ToLower(strings.Trim(host, "[]"))
}

// HostAllowed reports whether the request's Host header names one of allowed (ports ignored).
func HostAllowed(host string, allowed []string) bool {
	name := HostName(host)
	if name == "" {
		return false
	}
	for _, a := range allowed {
		if name == HostName(a) {
			return true
		}
	}
	return false
}

// HostsFromURLs returns the host names of the given URLs (invalid ones skipped).
func HostsFromURLs(urls ...string) []string {
	var out []string
	for _, raw := range urls {
		if u, err := url.Parse(strings.TrimSpace(raw)); err == nil && u.Host != "" {
			out = append(out, HostName(u.Host))
		}
	}
	return out
}

// ViaProxy reports whether a request came through a proxy or tunnel. cloudflared always adds
// these headers and remote clients can't strip them, so their absence means a direct local request.
func ViaProxy(r *http.Request) bool {
	for _, h := range []string{"CF-Connecting-IP", "Cf-Ray", "X-Forwarded-For", "X-Real-IP", "Forwarded"} {
		if r.Header.Get(h) != "" {
			return true
		}
	}
	return false
}

// ClientIP returns the caller's IP. The backend is only reachable directly (the host PC) or
// through cloudflared/Nginx, which set these headers; it must not be exposed directly otherwise.
func ClientIP(r *http.Request) string {
	if ip := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); ip != "" {
		return ip
	}
	if ip := strings.TrimSpace(r.Header.Get("X-Real-IP")); ip != "" {
		return ip
	}
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		if ip := strings.TrimSpace(strings.Split(xff, ",")[0]); ip != "" {
			return ip
		}
	}
	if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
		return host
	}
	return r.RemoteAddr
}
