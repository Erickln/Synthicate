// Package webui holds the built web app when the binary is built with -tags embedui (the Windows
// app: scripts/build-exe.sh copies frontend/dist into internal/webui/dist first).
package webui

import "io/fs"

// FS is the embedded app (index.html at its root), or nil when not built with -tags embedui.
func FS() fs.FS { return embedded() }
