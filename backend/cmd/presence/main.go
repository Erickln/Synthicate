// Command presence shows the Synthicate party's music as the host's Discord status.
//
// It must run where the Discord desktop app runs. party.sh picks the mode:
//
//	presence -mode direct  -url http://127.0.0.1:8090 -client-id ID   # Linux, macOS, Windows
//	presence -mode feed    -url http://127.0.0.1:8090 | presence.exe -mode discord -client-id ID   # WSL
//
// feed polls the party (GET /api/presence) and prints one JSON line per change; discord reads those
// lines on stdin. That way the Windows side never needs to reach into WSL over the network.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"log"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/Erickln/Synthicate/backend/internal/presence"
)

func main() {
	mode := flag.String("mode", "direct", "direct | feed | discord")
	base := flag.String("url", "http://127.0.0.1:8090", "the party's local address (feed, direct)")
	clientID := flag.String("client-id", os.Getenv("DISCORD_CLIENT_ID"), "Discord application ID (discord, direct)")
	every := flag.Duration("every", 3*time.Second, "how often to check the party")
	flag.Parse()
	log.SetFlags(0)
	log.SetPrefix("[presence] ")

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	switch *mode {
	case "feed":
		feed(ctx, *base, *every, os.Stdout)
	case "discord", "direct":
		if strings.TrimSpace(*clientID) == "" {
			log.Fatal("missing -client-id (the Discord application ID)")
		}
		updates := make(chan presence.Snapshot, 4)
		if *mode == "discord" {
			go readLines(ctx, os.Stdin, updates, stop)
		} else {
			go presence.Poll(ctx, *base, *every, updates)
		}
		presence.Run(ctx, presence.NewClient(strings.TrimSpace(*clientID)), updates, log.Printf)
	default:
		log.Fatalf("unknown -mode %q", *mode)
	}
}

// feed prints the party's state as JSON lines: on every change, and every 30 s anyway.
func feed(ctx context.Context, base string, every time.Duration, out *os.File) {
	updates := make(chan presence.Snapshot, 4)
	go presence.Poll(ctx, base, every, updates)
	enc := json.NewEncoder(out)
	for {
		select {
		case <-ctx.Done():
			return
		case s := <-updates:
			if err := enc.Encode(s); err != nil {
				return // the reader (presence.exe) is gone
			}
		}
	}
}

// readLines feeds snapshots from stdin; EOF (the feeder stopped) ends the program, which clears
// the Discord status.
func readLines(ctx context.Context, in *os.File, updates chan<- presence.Snapshot, stop func()) {
	sc := bufio.NewScanner(in)
	for sc.Scan() {
		var s presence.Snapshot
		if json.Unmarshal(sc.Bytes(), &s) != nil {
			continue
		}
		select {
		case updates <- s:
		case <-ctx.Done():
			return
		}
	}
	stop()
}
