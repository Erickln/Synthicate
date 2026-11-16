//go:build windows

package presence

import (
	"io"
	"os"
	"strconv"
)

// dial opens Discord's named pipe \\.\pipe\discord-ipc-0…9.
func dial() (io.ReadWriteCloser, error) {
	for i := 0; i < 10; i++ {
		f, err := os.OpenFile(`\\.\pipe\discord-ipc-`+strconv.Itoa(i), os.O_RDWR, 0)
		if err == nil {
			return f, nil
		}
	}
	return nil, ErrNoDiscord
}
