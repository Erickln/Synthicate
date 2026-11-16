package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Erickln/Synthicate/backend/internal/hub"
	"github.com/Erickln/Synthicate/backend/internal/room"
	"github.com/Erickln/Synthicate/backend/internal/search"
)

type fakeRooms struct {
	rooms map[string]*room.Room
}

func (f *fakeRooms) Create(context.Context) (*room.Room, string, error) {
	token := room.NewHostToken()
	now := time.Now().UTC()
	rm := &room.Room{RoomCode: room.GenerateCode(), HostTokenHash: room.HashToken(token), CreatedAt: now, ExpiresAt: now.Add(12 * time.Hour)}
	f.rooms[rm.RoomCode] = rm
	return rm, token, nil
}

func (f *fakeRooms) GetByCode(_ context.Context, code string) (*room.Room, error) {
	if rm, ok := f.rooms[code]; ok {
		return rm, nil
	}
	return nil, room.ErrNotFound
}

type fakeSearch struct {
	songs []room.Song
	err   error
}

func (f *fakeSearch) Search(_ context.Context, q string) ([]room.Song, error) {
	if _, err := search.NormalizeQuery(q); err != nil {
		return nil, err
	}
	return f.songs, f.err
}

type testEnv struct {
	h      http.Handler
	rooms  *fakeRooms
	search *fakeSearch
	pingOK bool
}

func newEnv(t *testing.T) *testEnv {
	t.Helper()
	e := &testEnv{rooms: &fakeRooms{rooms: map[string]*room.Room{}}, search: &fakeSearch{}, pingOK: true}
	e.h = NewRouter(Deps{
		Rooms:  e.rooms,
		Search: e.search,
		PingMongo: func(context.Context) error {
			if e.pingOK {
				return nil
			}
			return errors.New("down")
		},
		Logger:        slog.New(slog.NewTextHandler(io.Discard, nil)),
		CreateLimiter: NewRateLimiter(time.Hour, 100),
		SearchLimiter: NewRateLimiter(time.Hour, 100),
	})
	return e
}

func do(t *testing.T, h http.Handler, method, path string) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, path, nil))
	var body map[string]any
	if strings.HasPrefix(strings.TrimSpace(rec.Body.String()), "{") {
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("invalid JSON %q: %v", rec.Body.String(), err)
		}
	}
	return rec, body
}

func errCode(body map[string]any) string {
	e, _ := body["error"].(map[string]any)
	s, _ := e["code"].(string)
	return s
}

func TestHealth(t *testing.T) {
	e := newEnv(t)
	rec, body := do(t, e.h, "GET", "/api/health")
	if rec.Code != 200 || body["mongo"] != "ok" {
		t.Fatalf("got %d %v", rec.Code, body)
	}
	e.pingOK = false
	rec, body = do(t, e.h, "GET", "/api/health")
	if rec.Code != 503 || body["mongo"] != "down" {
		t.Fatalf("got %d %v", rec.Code, body)
	}
}

func TestCreateAndGetRoom(t *testing.T) {
	e := newEnv(t)
	rec, body := do(t, e.h, "POST", "/api/rooms")
	if rec.Code != 201 {
		t.Fatalf("create: %d %s", rec.Code, rec.Body)
	}
	code, _ := body["code"].(string)
	token, _ := body["hostToken"].(string)
	if !room.ValidCode(code) || token == "" || body["expiresAt"] == nil {
		t.Fatalf("bad create body %v", body)
	}
	if strings.Contains(rec.Body.String(), e.rooms.rooms[code].HostTokenHash) || strings.Contains(rec.Body.String(), "hostTokenHash") {
		t.Fatal("create response leaks the token hash")
	}

	for _, c := range []string{code, strings.ToLower(code)} {
		rec, body = do(t, e.h, "GET", "/api/rooms/"+c)
		if rec.Code != 200 || body["code"] != code || body["locked"] != false {
			t.Errorf("get %q: %d %v", c, rec.Code, body)
		}
		if strings.Contains(rec.Body.String(), "hostToken") {
			t.Error("get response leaks host token data")
		}
	}
}

func TestGetRoomErrors(t *testing.T) {
	e := newEnv(t)
	cases := []struct {
		path   string
		status int
		code   string
	}{
		{"/api/rooms/ZZZZ", 404, "room_not_found"},
		{"/api/rooms/AB0D", 400, "invalid_room_code"},
		{"/api/rooms/TOOLONG", 400, "invalid_room_code"},
	}
	for _, c := range cases {
		rec, body := do(t, e.h, "GET", c.path)
		if rec.Code != c.status || errCode(body) != c.code {
			t.Errorf("%s: got %d %v, want %d %s", c.path, rec.Code, body, c.status, c.code)
		}
	}

	// A room past expiresAt (TTL monitor hasn't run yet) is treated as gone.
	e.rooms.rooms["EXPD"] = &room.Room{RoomCode: "EXPD", ExpiresAt: time.Now().Add(-time.Minute)}
	if rec, body := do(t, e.h, "GET", "/api/rooms/EXPD"); rec.Code != 404 || errCode(body) != "room_not_found" {
		t.Errorf("expired room: %d %v", rec.Code, body)
	}
}

func TestSearchHandler(t *testing.T) {
	e := newEnv(t)
	e.search.songs = []room.Song{{VideoID: "aaaaaaaaaaa", Title: "T", Artist: "A", DurationSeconds: 100}}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, httptest.NewRequest("GET", "/api/search?q=x", nil))
	var songs []room.Song
	if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &songs) != nil || len(songs) != 1 {
		t.Fatalf("got %d %s", rec.Code, rec.Body)
	}
	if !strings.Contains(rec.Body.String(), `"durationSeconds":100`) {
		t.Errorf("unexpected JSON shape %s", rec.Body)
	}

	if rec, body := do(t, e.h, "GET", "/api/search?q=%20"); rec.Code != 400 || errCode(body) != "empty_query" {
		t.Errorf("empty: %d %v", rec.Code, body)
	}
	e.search.err = search.ErrTimeout
	if rec, body := do(t, e.h, "GET", "/api/search?q=x"); rec.Code != 504 || errCode(body) != "search_timeout" {
		t.Errorf("timeout: %d %v", rec.Code, body)
	}
}

func TestRateLimit(t *testing.T) {
	e := newEnv(t)
	h := NewRouter(Deps{
		Rooms: e.rooms, Search: e.search, PingMongo: func(context.Context) error { return nil },
		Logger:        slog.New(slog.NewTextHandler(io.Discard, nil)),
		CreateLimiter: NewRateLimiter(time.Hour, 2),
	})
	post := func(ip string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "/api/rooms", nil)
		req.Header.Set("CF-Connecting-IP", ip)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}
	for i := 0; i < 2; i++ {
		if rec := post("1.1.1.1"); rec.Code != 201 {
			t.Fatalf("request %d: %d", i+1, rec.Code)
		}
	}
	rec := post("1.1.1.1")
	if rec.Code != 429 || rec.Header().Get("Retry-After") == "" || !strings.Contains(rec.Body.String(), "rate_limited") {
		t.Fatalf("3rd request: %d %q %s", rec.Code, rec.Header().Get("Retry-After"), rec.Body)
	}
	if rec := post("2.2.2.2"); rec.Code != 201 {
		t.Errorf("other IP should not be limited: %d", rec.Code)
	}
}

func TestClientIP(t *testing.T) {
	mk := func(h map[string]string) *http.Request {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = "10.0.0.1:5555"
		for k, v := range h {
			r.Header.Set(k, v)
		}
		return r
	}
	cases := []struct {
		h    map[string]string
		want string
	}{
		{map[string]string{"CF-Connecting-IP": "1.1.1.1", "X-Real-IP": "2.2.2.2"}, "1.1.1.1"},
		{map[string]string{"X-Real-IP": "2.2.2.2", "X-Forwarded-For": "3.3.3.3"}, "2.2.2.2"},
		{map[string]string{"X-Forwarded-For": "3.3.3.3, 4.4.4.4"}, "3.3.3.3"},
		{nil, "10.0.0.1"},
	}
	for _, c := range cases {
		if got := ClientIP(mk(c.h)); got != c.want {
			t.Errorf("ClientIP(%v) = %q, want %q", c.h, got, c.want)
		}
	}
}

func TestUnknownRouteIsJSON(t *testing.T) {
	e := newEnv(t)
	if rec, body := do(t, e.h, "GET", "/api/nope"); rec.Code != 404 || errCode(body) != "not_found" {
		t.Errorf("got %d %v", rec.Code, body)
	}
	if rec, body := do(t, e.h, "DELETE", "/api/rooms"); rec.Code != 405 || errCode(body) != "method_not_allowed" {
		t.Errorf("got %d %v", rec.Code, body)
	}
}

type fakeLyrics struct {
	got []string
	err error
}

func (f *fakeLyrics) Lyrics(_ context.Context, vid, title, artist string, dur int) (json.RawMessage, error) {
	f.got = append(f.got, strings.Join([]string{vid, title, artist, time.Duration(dur * int(time.Second)).String()}, "|"))
	if f.err != nil {
		return nil, f.err
	}
	return json.RawMessage(`{"source":"lrclib","synced":true,"lines":[{"startMs":1000,"text":"hi"}]}`), nil
}

type fakeCatalog map[string]room.Song

func (c fakeCatalog) Lookup(v string) (room.Song, bool) { s, ok := c[v]; return s, ok }

func TestLyrics(t *testing.T) {
	ly := &fakeLyrics{}
	cat := fakeCatalog{"aaaaaaaaaaa": {VideoID: "aaaaaaaaaaa", Title: "Real Title", Artist: "Real Artist", DurationSeconds: 200}}
	h := NewRouter(Deps{
		Rooms: &fakeRooms{rooms: map[string]*room.Room{}}, Search: &fakeSearch{}, PingMongo: func(context.Context) error { return nil },
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)), Lyrics: ly, Catalog: cat,
	})
	// Catalog metadata wins over the query; unknown songs use the (clipped) query.
	rec, body := do(t, h, "GET", "/api/lyrics?videoId=aaaaaaaaaaa&title=evil&artist=x&duration=1")
	if rec.Code != 200 || body["source"] != "lrclib" || ly.got[0] != "aaaaaaaaaaa|Real Title|Real Artist|3m20s" {
		t.Fatalf("catalog song: %d %v %v", rec.Code, body, ly.got)
	}
	do(t, h, "GET", "/api/lyrics?videoId=bbbbbbbbbbb&title=Other&artist=Someone&duration=99999")
	if ly.got[1] != "bbbbbbbbbbb|Other|Someone|2h0m0s" {
		t.Fatalf("query song: %v", ly.got)
	}
	if rec, body := do(t, h, "GET", "/api/lyrics?videoId=bad"); rec.Code != 400 || errCode(body) != "invalid_video_id" {
		t.Fatalf("bad id: %d %v", rec.Code, body)
	}
	ly.err = search.ErrNoLyrics
	if rec, body := do(t, h, "GET", "/api/lyrics?videoId=ccccccccccc"); rec.Code != 404 || errCode(body) != "no_lyrics" {
		t.Fatalf("none: %d %v", rec.Code, body)
	}
}

type fakePresence struct{ p hub.Presence }

func (f fakePresence) Presence(context.Context) (hub.Presence, error) { return f.p, nil }

func TestPresenceIsLocalOnly(t *testing.T) {
	h := NewRouter(Deps{
		Rooms: &fakeRooms{rooms: map[string]*room.Room{}}, Search: &fakeSearch{}, PingMongo: func(context.Context) error { return nil },
		Logger:    slog.New(slog.NewTextHandler(io.Discard, nil)),
		Presence:  fakePresence{hub.Presence{State: "playing", Title: "Song", PositionMs: 1000}},
		PublicURL: "https://abc.trycloudflare.com",
	})
	rec, body := do(t, h, "GET", "/api/presence")
	if rec.Code != 200 || body["state"] != "playing" || body["title"] != "Song" || body["publicUrl"] != "https://abc.trycloudflare.com" {
		t.Fatalf("local: %d %v", rec.Code, body)
	}
	req := httptest.NewRequest("GET", "/api/presence", nil)
	req.Header.Set("CF-Connecting-IP", "1.2.3.4") // came through the tunnel
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req)
	if rec2.Code != 403 {
		t.Fatalf("via tunnel: %d", rec2.Code)
	}
}
