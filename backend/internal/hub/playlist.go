package hub

import (
	"net/url"
	"regexp"
	"strings"
)

var playlistIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{10,80}$`)

// ParsePlaylistID extracts a playlist ID from a YouTube Music / YouTube playlist link
// (…?list=ID, music.youtube.com/browse/VLID) or accepts a bare ID.
func ParsePlaylistID(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", false
	}
	if u, err := url.Parse(s); err == nil && u.Host != "" {
		host := strings.ToLower(u.Hostname())
		if host != "youtube.com" && !strings.HasSuffix(host, ".youtube.com") && host != "youtu.be" {
			return "", false
		}
		if id := u.Query().Get("list"); id != "" {
			s = id
		} else if strings.HasPrefix(u.Path, "/browse/") {
			s = strings.TrimPrefix(u.Path, "/browse/")
		} else {
			return "", false
		}
	}
	s = strings.TrimPrefix(s, "VL")
	if !playlistIDRe.MatchString(s) {
		return "", false
	}
	return s, true
}
