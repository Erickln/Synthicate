package presence

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"sync"
	"testing"
	"time"
)

var now = time.Date(2026, 11, 16, 20, 0, 0, 0, time.UTC)

func TestActivityFor(t *testing.T) {
	playing := Snapshot{State: "playing", Title: "Get Lucky", Artist: "Daft Punk", Art: "https://lh3.googleusercontent.com/x=w544-h544", PositionMs: 30_000, DurationSeconds: 248, PublicURL: "https://abc.trycloudflare.com/"}
	a := ActivityFor(playing, now)
	if a.Type != TypeListening || a.Details != "Get Lucky" || a.State != "by Daft Punk" {
		t.Fatalf("text: %+v", a)
	}
	if a.Timestamps.Start != now.UnixMilli()-30_000 || a.Timestamps.End != a.Timestamps.Start+248_000 {
		t.Fatalf("time bar: %+v", a.Timestamps)
	}
	if a.Assets.LargeImage != playing.Art || a.Assets.SmallImage != "https://abc.trycloudflare.com"+LogoPath || a.Assets.LargeText != "Get Lucky — Daft Punk" {
		t.Fatalf("images: %+v", a.Assets)
	}
	if len(a.Buttons) != 1 || a.Buttons[0].Label != "Join the party" || a.Buttons[0].URL != "https://abc.trycloudflare.com/" {
		t.Fatalf("button: %+v", a.Buttons)
	}

	paused := playing
	paused.State = "paused"
	p := ActivityFor(paused, now)
	if p.State != "Paused · by Daft Punk" || p.Timestamps != nil || p.Details != "Get Lucky" {
		t.Fatalf("paused: %+v", p)
	}

	idle := ActivityFor(Snapshot{State: "idle", PublicURL: "https://abc.trycloudflare.com"}, now)
	if idle.Details != "Waiting for the next song" || idle.Assets.LargeImage != "https://abc.trycloudflare.com"+LogoPath || len(idle.Buttons) != 1 {
		t.Fatalf("idle: %+v", idle)
	}
	if ActivityFor(Snapshot{State: "offline"}, now) != nil {
		t.Fatal("offline clears the status")
	}
	// No public https link (no tunnel): no button, no badge; plain-http art isn't used.
	local := ActivityFor(Snapshot{State: "playing", Title: "X", Art: "http://insecure/x.jpg", PublicURL: "http://localhost:8090"}, now)
	if local.Buttons != nil || local.Assets != nil || local.Details != "Unknown song" {
		t.Fatalf("local: %+v", local)
	}
}

// fakeDiscord speaks Discord's IPC on one end of a pipe.
type fakeDiscord struct {
	mu          sync.Mutex
	activities  []json.RawMessage // "null" for a clear
	rejectTypes bool
}

func readFrame(r io.Reader) (uint32, []byte, error) {
	var hdr [8]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return 0, nil, err
	}
	data := make([]byte, binary.LittleEndian.Uint32(hdr[4:8]))
	_, err := io.ReadFull(r, data)
	return binary.LittleEndian.Uint32(hdr[0:4]), data, err
}

func writeFrame(w io.Writer, op uint32, v any) {
	data, _ := json.Marshal(v)
	buf := make([]byte, 8+len(data))
	binary.LittleEndian.PutUint32(buf[0:4], op)
	binary.LittleEndian.PutUint32(buf[4:8], uint32(len(data)))
	copy(buf[8:], data)
	_, _ = w.Write(buf)
}

func (f *fakeDiscord) serve(conn net.Conn, clientID string) {
	defer conn.Close()
	op, data, err := readFrame(conn)
	if err != nil || op != opHandshake {
		return
	}
	var hs struct {
		ClientID string `json:"client_id"`
	}
	_ = json.Unmarshal(data, &hs)
	if hs.ClientID != clientID {
		writeFrame(conn, opClose, map[string]any{"code": 4000, "message": "Invalid Client ID"})
		return
	}
	writeFrame(conn, opFrame, map[string]any{"cmd": "DISPATCH", "evt": "READY"})
	for {
		_, data, err := readFrame(conn)
		if err != nil {
			return
		}
		var req struct {
			Nonce string `json:"nonce"`
			Args  struct {
				Activity json.RawMessage `json:"activity"`
			} `json:"args"`
		}
		_ = json.Unmarshal(data, &req)
		var act map[string]any
		_ = json.Unmarshal(req.Args.Activity, &act)
		if f.rejectTypes && act["type"] != nil {
			writeFrame(conn, opFrame, map[string]any{"cmd": "SET_ACTIVITY", "evt": "ERROR", "nonce": req.Nonce, "data": map[string]any{"code": 4000, "message": "child \"activity\" fails because [\"type\" is not allowed]"}})
			continue
		}
		f.mu.Lock()
		if len(req.Args.Activity) == 0 {
			f.activities = append(f.activities, json.RawMessage("null"))
		} else {
			f.activities = append(f.activities, req.Args.Activity)
		}
		f.mu.Unlock()
		writeFrame(conn, opFrame, map[string]any{"cmd": "SET_ACTIVITY", "nonce": req.Nonce, "data": act})
	}
}

func (f *fakeDiscord) got() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]string, len(f.activities))
	for i, a := range f.activities {
		out[i] = string(a)
	}
	return out
}

func clientFor(f *fakeDiscord, id string) *Client {
	c := NewClient(id)
	c.Timeout = 2 * time.Second
	c.Dial = func() (io.ReadWriteCloser, error) {
		a, b := net.Pipe()
		go f.serve(b, "123456789")
		return a, nil
	}
	return c
}

func TestClientSetsAndClears(t *testing.T) {
	f := &fakeDiscord{}
	c := clientFor(f, "123456789")
	if err := c.Connect(); err != nil {
		t.Fatal(err)
	}
	a := ActivityFor(Snapshot{State: "playing", Title: "Song", Artist: "Artist", DurationSeconds: 100}, now)
	if err := c.SetActivity(a); err != nil {
		t.Fatal(err)
	}
	if err := c.SetActivity(nil); err != nil {
		t.Fatal(err)
	}
	got := f.got()
	if len(got) != 2 || got[1] != "null" {
		t.Fatalf("activities = %v", got)
	}
	var sent Activity
	_ = json.Unmarshal([]byte(got[0]), &sent)
	if sent.Details != "Song" || sent.Type != TypeListening {
		t.Fatalf("sent = %+v", sent)
	}
}

func TestClientFallsBackWhenTypeIsRejected(t *testing.T) {
	f := &fakeDiscord{rejectTypes: true}
	c := clientFor(f, "123456789")
	if err := c.Connect(); err != nil {
		t.Fatal(err)
	}
	if err := c.SetActivity(&Activity{Type: TypeListening, Details: "Song"}); err != nil {
		t.Fatalf("retry without type: %v", err)
	}
	if got := f.got(); len(got) != 1 || json.Valid([]byte(got[0])) && containsType(got[0]) {
		t.Fatalf("activities = %v", got)
	}
}

func containsType(s string) bool {
	var m map[string]any
	_ = json.Unmarshal([]byte(s), &m)
	_, ok := m["type"]
	return ok
}

func TestClientRejectsAWrongClientID(t *testing.T) {
	c := clientFor(&fakeDiscord{}, "wrong")
	if err := c.Connect(); err == nil {
		t.Fatal("a wrong application ID must fail the handshake")
	}
}

func TestRunShowsUpdatesAndClearsOnExit(t *testing.T) {
	f := &fakeDiscord{}
	c := clientFor(f, "123456789")
	ctx, cancel := context.WithCancel(context.Background())
	updates := make(chan Snapshot, 4)
	done := make(chan struct{})
	go func() {
		Run(ctx, c, updates, func(string, ...any) {})
		close(done)
	}()
	updates <- Snapshot{State: "playing", Title: "One", Artist: "A", DurationSeconds: 100}
	updates <- Snapshot{State: "playing", Title: "One", Artist: "A", DurationSeconds: 100, PositionMs: 50} // drift: no resend
	updates <- Snapshot{State: "paused", Title: "One", Artist: "A"}
	deadline := time.Now().Add(2 * time.Second)
	for len(f.got()) < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-done
	got := f.got()
	if len(got) != 3 || got[2] != "null" {
		t.Fatalf("activities = %v (want playing, paused, clear)", got)
	}
}
