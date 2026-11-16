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
	"fmt"
	"log"
	"net/http"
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
			go poll(ctx, *base, *every, updates)
		}
		presence.Run(ctx, presence.NewClient(strings.TrimSpace(*clientID)), updates, log.Printf)
	default:
		log.Fatalf("unknown -mode %q", *mode)
	}
}

// feed prints the party's state as JSON lines: on every change, and every 30 s anyway.
func feed(ctx context.Context, base string, every time.Duration, out *os.File) {
	updates := make(chan presence.Snapshot, 4)
	go poll(ctx, base, every, updates)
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

// poll sends the party's state when it changes (and every 30 s). Unreachable for ~10 s → "offline"
// (the status is cleared).
func poll(ctx context.Context, base string, every time.Duration, updates chan<- presence.Snapshot) {
	client := &http.Client{Timeout: 5 * time.Second}
	url := strings.TrimRight(base, "/") + "/api/presence"
	var last presence.Snapshot
	var lastSent time.Time
	fails := 0
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		s, err := fetch(ctx, client, url)
		if err != nil {
			fails++
			if fails < 3 {
				s = last
			} else {
				s = presence.Snapshot{State: "offline"}
			}
		} else {
			fails = 0
		}
		if changed(last, s, every) || time.Since(lastSent) > 30*time.Second {
			select {
			case updates <- s:
				last, lastSent = s, time.Now()
			case <-ctx.Done():
				return
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func fetch(ctx context.Context, client *http.Client, url string) (presence.Snapshot, error) {
	var s presence.Snapshot
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return s, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return s, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return s, fmt.Errorf("party answered %s", resp.Status)
	}
	return s, json.NewDecoder(resp.Body).Decode(&s)
}

// changed: a new song/state/link, or the timeline moved more than expected (a seek/restart).
func changed(a, b presence.Snapshot, every time.Duration) bool {
	if a.State != b.State || a.VideoID != b.VideoID || a.PublicURL != b.PublicURL || a.Title != b.Title {
		return true
	}
	if b.State != "playing" {
		return false
	}
	expected := a.PositionMs + every.Milliseconds()
	diff := b.PositionMs - expected
	return diff > 3000 || diff < -3000
}
