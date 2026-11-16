package hub

import (
	"net/url"
	"regexp"
	"strings"
)

var (
	playlistIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{10,80}$`)
	videoIDRe    = regexp.MustCompile(`^[A-Za-z0-9_-]{11}$`)
)

// Import target kinds.
const (
	ImportPlaylist = "playlist" // a YouTube Music / YouTube playlist
	ImportMix      = "mix"      // the mix ("radio") of one song, rebuilt from the song
)

// ParseImportTarget reads what the host pasted into the import box:
//   - a song link (music.youtube.com/watch?v=ID, youtu.be/ID), alone or inside an auto-generated
//     mix (list=RD…, which can't be read without sign-in) -> the mix of that song
//   - a song link inside a real playlist (watch?v=ID&list=PL…) -> that playlist
//   - a playlist link (…?list=ID, music.youtube.com/browse/VLID) or a bare playlist ID -> playlist
func ParseImportTarget(raw string) (kind, id string, ok bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", "", false
	}
	if u, err := url.Parse(s); err == nil && u.Host != "" {
		host := strings.ToLower(u.Hostname())
		if host != "youtube.com" && !strings.HasSuffix(host, ".youtube.com") && host != "youtu.be" {
			return "", "", false
		}
		q := u.Query()
		list := strings.TrimPrefix(q.Get("list"), "VL")
		video := q.Get("v")
		if host == "youtu.be" {
			video = strings.Trim(u.Path, "/")
		}
		switch {
		case video != "" && (list == "" || strings.HasPrefix(list, "RD")):
			if !videoIDRe.MatchString(video) {
				return "", "", false
			}
			return ImportMix, video, true
		case list != "":
			s = list
		case strings.HasPrefix(u.Path, "/browse/"):
			s = strings.TrimPrefix(u.Path, "/browse/")
		default:
			return "", "", false
		}
	}
	s = strings.TrimPrefix(s, "VL")
	if !playlistIDRe.MatchString(s) {
		return "", "", false
	}
	return ImportPlaylist, s, true
}
