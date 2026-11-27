package search

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Erickln/Synthicate/backend/internal/room"
)

const songsJSON = `[{"videoId":"aaaaaaaaaaa","title":"Get Lucky","artist":"Daft Punk","thumbnail":"t.jpg","durationSeconds":369}]`

type fakeUpstream struct {
	srv   *httptest.Server
	calls atomic.Int32
	last  atomic.Value // last raw query string
}

func newFake(t *testing.T, h func(w http.ResponseWriter, r *http.Request)) *fakeUpstream {
	f := &fakeUpstream{}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.calls.Add(1)
		f.last.Store(r.URL.Path + "?" + r.URL.RawQuery)
		h(w, r)
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func okHandler(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(songsJSON))
}

func TestSearchCachesNormalizedQuery(t *testing.T) {
	f := newFake(t, okHandler)
	c := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))
	ctx := context.Background()

	songs, err := c.Search(ctx, "  Daft   Punk ")
	if err != nil || len(songs) != 1 || songs[0].VideoID != "aaaaaaaaaaa" || songs[0].DurationSeconds != 369 {
		t.Fatalf("songs=%+v err=%v", songs, err)
	}
	if got := f.last.Load().(string); got != "/search?q=Daft+Punk" {
		t.Errorf("upstream got %q", got)
	}
	if _, err := c.Search(ctx, "daft punk"); err != nil {
		t.Fatal(err)
	}
	if n := f.calls.Load(); n != 1 {
		t.Errorf("upstream calls = %d, want 1 (cache hit)", n)
	}
}

func TestSearchCacheExpiry(t *testing.T) {
	f := newFake(t, okHandler)
	cache := NewCache(time.Minute, 10)
	now := time.Now()
	cache.now = func() time.Time { return now }
	c := NewClient(f.srv.URL, time.Second, cache)

	_, _ = c.Search(context.Background(), "x")
	now = now.Add(61 * time.Second)
	_, _ = c.Search(context.Background(), "x")
	if n := f.calls.Load(); n != 2 {
		t.Errorf("upstream calls = %d, want 2 after expiry", n)
	}
}

func TestSearchErrorsNotCached(t *testing.T) {
	var fail atomic.Bool
	fail.Store(true)
	f := newFake(t, func(w http.ResponseWriter, r *http.Request) {
		if fail.Load() {
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"error":{"code":"upstream_error","message":"boom"}}`))
			return
		}
		okHandler(w, r)
	})
	c := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))

	if _, err := c.Search(context.Background(), "x"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v, want ErrUnavailable", err)
	}
	fail.Store(false)
	if _, err := c.Search(context.Background(), "x"); err != nil {
		t.Fatalf("second call err = %v", err)
	}
	if n := f.calls.Load(); n != 2 {
		t.Errorf("upstream calls = %d, want 2", n)
	}
}

func TestSearchEmptyResultsNotCached(t *testing.T) {
	var empty atomic.Bool
	empty.Store(true)
	f := newFake(t, func(w http.ResponseWriter, r *http.Request) {
		if empty.Load() {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`[]`))
			return
		}
		okHandler(w, r)
	})
	c := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))

	if songs, err := c.Search(context.Background(), "x"); err != nil || len(songs) != 0 {
		t.Fatalf("songs=%+v err=%v", songs, err)
	}
	empty.Store(false)
	if songs, err := c.Search(context.Background(), "x"); err != nil || len(songs) != 1 {
		t.Fatalf("after recovery: songs=%+v err=%v, want 1 song (empty answer must not be cached)", songs, err)
	}
}

func TestSearchValidatesLocally(t *testing.T) {
	f := newFake(t, okHandler)
	c := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))
	for _, q := range []string{"", "   "} {
		if _, err := c.Search(context.Background(), q); !errors.Is(err, ErrEmptyQuery) {
			t.Errorf("Search(%q) err = %v", q, err)
		}
	}
	if _, err := c.Search(context.Background(), strings.Repeat("x", 201)); !errors.Is(err, ErrQueryTooLong) {
		t.Errorf("long query err = %v", err)
	}
	if n := f.calls.Load(); n != 0 {
		t.Errorf("upstream called %d times for invalid queries", n)
	}
}

func TestSearchPassesThrough400(t *testing.T) {
	f := newFake(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"code":"invalid_request","message":"limit: too big"}}`))
	})
	c := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))
	_, err := c.Search(context.Background(), "x")
	var se *Error
	if !errors.As(err, &se) || se.Status != 400 || se.Code != "invalid_request" || se.Message != "limit: too big" {
		t.Errorf("err = %#v", err)
	}
}

func TestSearchTimeoutAndUnreachable(t *testing.T) {
	release := make(chan struct{})
	f := newFake(t, func(w http.ResponseWriter, _ *http.Request) { <-release })
	defer close(release)
	c := NewClient(f.srv.URL, 100*time.Millisecond, NewCache(time.Minute, 10))
	if _, err := c.Search(context.Background(), "x"); !errors.Is(err, ErrTimeout) {
		t.Errorf("hung upstream err = %v, want ErrTimeout", err)
	}

	f504 := newFake(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusGatewayTimeout) })
	if _, err := NewClient(f504.srv.URL, time.Second, NewCache(0, 0)).Search(context.Background(), "x"); !errors.Is(err, ErrTimeout) {
		t.Errorf("upstream 504 err = %v, want ErrTimeout", err)
	}

	dead := NewClient("http://127.0.0.1:1", time.Second, NewCache(0, 0))
	if _, err := dead.Search(context.Background(), "x"); !errors.Is(err, ErrUnavailable) {
		t.Errorf("unreachable err = %v, want ErrUnavailable", err)
	}
}

func TestRadio(t *testing.T) {
	f := newFake(t, okHandler)
	c := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))
	songs, err := c.Radio(context.Background(), "seedseedsee", 5, false)
	if err != nil || len(songs) != 1 {
		t.Fatalf("songs=%v err=%v", songs, err)
	}
	if got := f.last.Load().(string); got != "/radio?limit=5&videoId=seedseedsee&videos=false" {
		t.Errorf("upstream got %q", got)
	}
}

func TestCacheEvictsAtCapacity(t *testing.T) {
	c := NewCache(time.Minute, 2)
	now := time.Now()
	c.now = func() time.Time { return now }
	c.Set("a", nil)
	now = now.Add(time.Second)
	c.Set("b", nil)
	now = now.Add(time.Second)
	c.Set("c", nil)
	if c.Len() != 2 {
		t.Fatalf("len = %d, want 2", c.Len())
	}
	if _, ok := c.Get("a"); ok {
		t.Error("oldest entry should have been evicted")
	}
	if _, ok := c.Get("c"); !ok {
		t.Error("newest entry missing")
	}
}

func TestCatalogRecordsSearchAndRadio(t *testing.T) {
	f := newFake(t, okHandler)
	c := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))
	if _, ok := c.Lookup("aaaaaaaaaaa"); ok {
		t.Fatal("catalog should start empty")
	}
	if _, err := c.Search(context.Background(), "x"); err != nil {
		t.Fatal(err)
	}
	s, ok := c.Lookup("aaaaaaaaaaa")
	if !ok || s.Title != "Get Lucky" || s.DurationSeconds != 369 {
		t.Fatalf("lookup after search = %+v %v", s, ok)
	}
	// Cache hits also refresh the catalog; radio results are recorded too.
	c2 := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))
	if _, err := c2.Radio(context.Background(), "seedseedsee", 5, true); err != nil {
		t.Fatal(err)
	}
	if _, ok := c2.Lookup("aaaaaaaaaaa"); !ok {
		t.Fatal("radio results not recorded")
	}
}

func TestCatalogExpiryAndCap(t *testing.T) {
	cat := NewCatalog(time.Minute, 2)
	now := time.Now()
	cat.now = func() time.Time { return now }
	cat.Record([]room.Song{{VideoID: "a"}})
	now = now.Add(time.Second) // distinct times: entries recorded together expire together (any may go)
	cat.Record([]room.Song{{VideoID: "b"}})
	now = now.Add(time.Second)
	cat.Record([]room.Song{{VideoID: "c"}}) // over the cap: oldest goes
	if _, ok := cat.Lookup("a"); ok {
		t.Error("oldest entry should be evicted")
	}
	if _, ok := cat.Lookup("c"); !ok {
		t.Error("newest entry missing")
	}
	now = now.Add(2 * time.Minute)
	if _, ok := cat.Lookup("c"); ok {
		t.Error("expired entry still found")
	}
}

func TestPlaylistClient(t *testing.T) {
	f := newFake(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("id") == "PLmissing00" {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":{"code":"playlist_unavailable","message":"Playlist not found or not public"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"title":"Party Hits","total":3,"songs":[{"videoId":"p1p1p1p1p1p","title":"P1","artist":"A","thumbnail":"","durationSeconds":200,"kind":"song"}]}`))
	})
	c := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))
	title, songs, total, err := c.Playlist(context.Background(), "PLparty0000", 200)
	if err != nil || title != "Party Hits" || total != 3 || len(songs) != 1 || songs[0].Kind != "song" {
		t.Fatalf("playlist = %q %v %d %v", title, songs, total, err)
	}
	if _, ok := c.Lookup("p1p1p1p1p1p"); !ok {
		t.Fatal("imported tracks must be recorded in the catalog")
	}
	if got := f.last.Load().(string); got != "/playlist?id=PLparty0000&limit=200" {
		t.Errorf("upstream got %q", got)
	}
	_, _, _, err = c.Playlist(context.Background(), "PLmissing00", 200)
	var se *Error
	if !errors.As(err, &se) || se.Code != "playlist_unavailable" || se.PublicMessage() == "" {
		t.Fatalf("missing playlist err = %v", err)
	}
}

func TestMixClient(t *testing.T) {
	f := newFake(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"title":"Mix – Seed","total":2,"songs":[{"videoId":"seedseedsee","title":"Seed","artist":"A","thumbnail":"","durationSeconds":200,"kind":"song"}]}`))
	})
	c := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))
	title, songs, total, err := c.Mix(context.Background(), "seedseedsee", 50)
	if err != nil || title != "Mix – Seed" || total != 2 || len(songs) != 1 {
		t.Fatalf("mix = %q %v %d %v", title, songs, total, err)
	}
	if got := f.last.Load().(string); got != "/mix?limit=50&videoId=seedseedsee" {
		t.Errorf("upstream got %q", got)
	}
	if _, ok := c.Lookup("seedseedsee"); !ok {
		t.Fatal("mix tracks must be recorded in the catalog")
	}
}

func TestForYouClient(t *testing.T) {
	connected := true
	f := newFake(t, func(w http.ResponseWriter, _ *http.Request) {
		if !connected {
			w.WriteHeader(http.StatusConflict)
			_, _ = w.Write([]byte(`{"error":{"code":"not_connected","message":"no account"}}`))
			return
		}
		okHandler(w, nil)
	})
	c := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))
	songs, err := c.ForYou(context.Background(), 25, []string{"aaaaaaaaaaa", "bbbbbbbbbbb"}, true, "")
	if err != nil || len(songs) != 1 || f.last.Load().(string) != "/foryou?exclude=aaaaaaaaaaa%2Cbbbbbbbbbbb&limit=25&videos=true" {
		t.Fatalf("foryou = %v %v (%v)", songs, err, f.last.Load())
	}
	if _, ok := c.Lookup("aaaaaaaaaaa"); !ok {
		t.Fatal("for-you tracks must be recorded in the catalog")
	}
	connected = false
	_, err = c.ForYou(context.Background(), 25, nil, true, "")
	if !errors.Is(err, ErrNotConnected) || ErrNotConnected.ErrorCode() != "not_connected" {
		t.Fatalf("not connected err = %v", err)
	}
}

func TestLikeStatusAndRate(t *testing.T) {
	var lastBody string
	f := newFake(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/likestatus":
			_, _ = w.Write([]byte(`{"liked":true}`))
		case "/rate":
			b, _ := io.ReadAll(r.Body)
			lastBody = string(b)
			_, _ = w.Write([]byte(`{"liked":false}`))
		}
	})
	c := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))
	rating, err := c.Rating(context.Background(), "aaaaaaaaaaa")
	if err != nil || rating != RatingLike {
		t.Fatalf("rating = %v %v", rating, err)
	}
	if err := c.Rate(context.Background(), "aaaaaaaaaaa", RatingDislike); err != nil || !strings.Contains(lastBody, `"rating":"DISLIKE"`) {
		t.Fatalf("dislike: %v body=%s", err, lastBody)
	}
	if err := c.Rate(context.Background(), "aaaaaaaaaaa", "meh"); err == nil {
		t.Fatal("unknown rating must fail")
	}
	if err := c.Rate(context.Background(), "aaaaaaaaaaa", RatingNone); err != nil || !strings.Contains(lastBody, `"rating":"INDIFFERENT"`) {
		t.Fatalf("rate: %v body=%s", err, lastBody)
	}
	nc := newFake(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusConflict) })
	c2 := NewClient(nc.srv.URL, time.Second, NewCache(time.Minute, 10))
	if _, err := c2.Rating(context.Background(), "aaaaaaaaaaa"); !errors.Is(err, ErrNotConnected) {
		t.Fatalf("not connected: %v", err)
	}
}

func TestLyricsAndLoginExpired(t *testing.T) {
	f := newFake(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/lyrics" && r.URL.Query().Get("videoId") == "nonenonenon":
			w.WriteHeader(http.StatusNotFound)
		case r.URL.Path == "/lyrics":
			_, _ = w.Write([]byte(`{"source":"ytmusic","synced":false,"lines":[],"text":"la la"}`))
		default:
			w.WriteHeader(http.StatusConflict)
			_, _ = w.Write([]byte(`{"error":{"code":"login_expired","message":"expired"}}`))
		}
	})
	c := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))
	raw, err := c.Lyrics(context.Background(), "aaaaaaaaaaa", "T", "A", 200)
	if err != nil || !strings.Contains(string(raw), "la la") || !strings.Contains(f.last.Load().(string), "duration=200") {
		t.Fatalf("lyrics = %s %v", raw, err)
	}
	if _, err := c.Lyrics(context.Background(), "nonenonenon", "", "", 0); !errors.Is(err, ErrNoLyrics) {
		t.Fatalf("no lyrics: %v", err)
	}
	if _, err := c.Rating(context.Background(), "aaaaaaaaaaa"); !errors.Is(err, ErrLoginExpired) || ErrLoginExpired.ErrorCode() != "login_expired" {
		t.Fatalf("expired login: %v", err)
	}
	if _, err := c.ForYou(context.Background(), 5, nil, true, ""); !errors.Is(err, ErrLoginExpired) {
		t.Fatalf("expired login (foryou): %v", err)
	}
}

func TestAddHistory(t *testing.T) {
	var path, body string
	f := newFake(t, func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		path, body = r.Method+" "+r.URL.Path, string(b)
		_, _ = w.Write([]byte(`{"added":true}`))
	})
	c := NewClient(f.srv.URL, time.Second, NewCache(time.Minute, 10))
	if err := c.AddHistory(context.Background(), "aaaaaaaaaaa"); err != nil || path != "POST /history" || body != `{"videoId":"aaaaaaaaaaa"}` {
		t.Fatalf("err=%v %s %s", err, path, body)
	}
	nc := newFake(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusConflict) })
	if err := NewClient(nc.srv.URL, time.Second, NewCache(time.Minute, 10)).AddHistory(context.Background(), "aaaaaaaaaaa"); !errors.Is(err, ErrNotConnected) {
		t.Fatalf("not connected: %v", err)
	}
}
