//go:build !windows

package presence

import (
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
)

// dial finds the Discord IPC socket: $XDG_RUNTIME_DIR, $TMPDIR, /tmp, including the Flatpak and
// Snap locations, discord-ipc-0…9.
func dial() (io.ReadWriteCloser, error) {
	var bases []string
	for _, env := range []string{"XDG_RUNTIME_DIR", "TMPDIR", "TMP", "TEMP"} {
		if v := os.Getenv(env); v != "" {
			bases = append(bases, v)
		}
	}
	bases = append(bases, "/tmp")
	for _, base := range bases {
		for _, sub := range []string{"", "app/com.discordapp.Discord", "snap.discord", ".flatpak/com.discordapp.Discord/xdg-run"} {
			for i := 0; i < 10; i++ {
				p := filepath.Join(base, sub, "discord-ipc-"+strconv.Itoa(i))
				if conn, err := net.Dial("unix", p); err == nil {
					return conn, nil
				}
			}
		}
	}
	return nil, ErrNoDiscord
}
