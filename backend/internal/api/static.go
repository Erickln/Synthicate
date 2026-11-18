package api

import (
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// ContentSecurityPolicy for the built app: our own code only, plus the YouTube player (script and
// iframe) and album art from YouTube's image hosts (any https image, as those hosts vary). Even if
// a bug ever let a song title inject markup, no outside script could run or steal the host token.
// The API and WebSocket are same-origin ('self' covers ws/wss on the same host).
// YouTube's hosts are given without a scheme: on the host's own http://localhost page the player
// library loads http://www.youtube.com/iframe_api (YouTube then serves it over https).
const ContentSecurityPolicy = "default-src 'self'; " +
	"script-src 'self' www.youtube.com s.ytimg.com; " +
	"frame-src www.youtube.com; " +
	"img-src 'self' data: https:; media-src 'self' https:; " +
	"style-src 'self' 'unsafe-inline'; font-src 'self' data:; " +
	"connect-src 'self'; worker-src 'self'; " +
	"object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"

// StaticHandler serves a built single-page app from dir (party mode):
//   - existing files are served; hashed files under assets/ are cached forever
//   - unknown paths without a file extension get index.html (client-side routes like /join/ABCD)
//   - unknown paths with an extension (e.g. a stale /assets/old.js) get a 404, not HTML
//
// Access is confined to dir via os.DirFS, so "../" can't escape it.
func StaticHandler(dir string) (http.Handler, error) {
	root, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	fsys := os.DirFS(root)
	if _, err := fs.Stat(fsys, "index.html"); err != nil {
		return nil, fmt.Errorf("static dir %s has no index.html (build the frontend first): %w", root, err)
	}
	return StaticHandlerFS(fsys), nil
}

// StaticHandlerFS serves a built single-page app from fsys (same rules as StaticHandler), e.g. the
// copy embedded in the Windows app. fsys must contain index.html.
func StaticHandlerFS(fsys fs.FS) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", ContentSecurityPolicy)
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed")
			return
		}
		p := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if p != "" && fs.ValidPath(p) {
			if info, err := fs.Stat(fsys, p); err == nil && !info.IsDir() {
				if strings.HasPrefix(p, "assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				} else {
					w.Header().Set("Cache-Control", "no-cache")
				}
				http.ServeFileFS(w, r, fsys, p)
				return
			}
			if path.Ext(p) != "" {
				http.NotFound(w, r)
				return
			}
		}
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFileFS(w, r, fsys, "index.html")
	})
}
