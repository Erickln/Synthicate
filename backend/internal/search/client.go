// Package search proxies song search and radio to the Python search service.
package search

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/Erickln/Synthicate/backend/internal/room"
)

const MaxQueryLength = 200

// Error is a client-facing error with a stable code and HTTP status.
type Error struct {
	Status  int
	Code    string
	Message string
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

// ErrorCode is the stable code (lets other packages check it without importing this one).
func (e *Error) ErrorCode() string { return e.Code }

// PublicMessage is safe to show to users.
func (e *Error) PublicMessage() string { return e.Message }

var (
	ErrEmptyQuery   = &Error{http.StatusBadRequest, "empty_query", "query must not be empty"}
	ErrQueryTooLong = &Error{http.StatusBadRequest, "query_too_long", fmt.Sprintf("query must be at most %d characters", MaxQueryLength)}
	ErrTimeout      = &Error{http.StatusGatewayTimeout, "search_timeout", "search service did not respond in time"}
	ErrUnavailable  = &Error{http.StatusBadGateway, "search_unavailable", "search service is unavailable"}
	// ErrNotConnected: no YouTube Music account is connected to the search service (For You).
	ErrNotConnected = &Error{http.StatusConflict, "not_connected", "no YouTube Music account is connected"}
	// ErrLoginExpired: an account is connected but YouTube rejects its saved login.
	ErrLoginExpired = &Error{http.StatusConflict, "login_expired", "the YouTube Music login expired; run ./scripts/connect-ytmusic.sh"}
	// ErrNoLyrics: neither YouTube Music nor LRCLIB has lyrics for the song.
	ErrNoLyrics = &Error{http.StatusNotFound, "no_lyrics", "no lyrics available for this song"}
)

// Client calls the Python search service, caching search results.
type Client struct {
	baseURL string
	http    *http.Client
	cache   *Cache
	catalog *Catalog
}

func NewClient(baseURL string, timeout time.Duration, cache *Cache) *Client {
	return &Client{
		baseURL: strings.TrimRight(baseURL, "/"),
		http:    &http.Client{Timeout: timeout},
		cache:   cache,
		catalog: NewCatalog(24*time.Hour, 20000),
	}
}

// Lookup reports whether the server got this song from YouTube Music (search or radio), with
// its trusted metadata. Implements hub.Catalog.
func (c *Client) Lookup(videoID string) (room.Song, bool) { return c.catalog.Lookup(videoID) }

// NormalizeQuery trims and validates a query, returning the cleaned query.
func NormalizeQuery(q string) (string, error) {
	q = strings.Join(strings.Fields(q), " ")
	if q == "" {
		return "", ErrEmptyQuery
	}
	if len([]rune(q)) > MaxQueryLength {
		return "", ErrQueryTooLong
	}
	return q, nil
}

// Search returns songs for q, served from cache when possible.
func (c *Client) Search(ctx context.Context, q string) ([]room.Song, error) {
	q, err := NormalizeQuery(q)
	if err != nil {
		return nil, err
	}
	key := strings.ToLower(q)
	if songs, ok := c.cache.Get(key); ok {
		c.catalog.Record(songs)
		return songs, nil
	}
	songs, err := c.get(ctx, "/search", url.Values{"q": {q}})
	if err != nil {
		return nil, err
	}
	// Never remember "nothing found": an empty answer can be a hiccup upstream, and caching it
	// would show "No songs found" for that query until the entry expires.
	if len(songs) > 0 {
		c.cache.Set(key, songs)
	}
	c.catalog.Record(songs)
	return songs, nil
}

// Radio returns up to limit tracks related to videoID (not cached; used for autoplay refill).
func (c *Client) Radio(ctx context.Context, videoID string, limit int, allowVideos bool) ([]room.Song, error) {
	songs, err := c.get(ctx, "/radio", url.Values{"videoId": {videoID}, "limit": {strconv.Itoa(limit)}, "videos": {strconv.FormatBool(allowVideos)}})
	if err == nil {
		c.catalog.Record(songs)
	}
	return songs, err
}

type upstreamError struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func (c *Client) get(ctx context.Context, path string, params url.Values) ([]room.Song, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path+"?"+params.Encode(), nil)
	if err != nil {
		return nil, fmt.Errorf("build request: %w", err)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		if isTimeout(err) {
			return nil, ErrTimeout
		}
		return nil, ErrUnavailable
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return nil, ErrUnavailable
	}

	switch {
	case resp.StatusCode == http.StatusOK:
		var songs []room.Song
		if err := json.Unmarshal(body, &songs); err != nil {
			return nil, ErrUnavailable
		}
		if songs == nil {
			songs = []room.Song{}
		}
		return songs, nil
	case resp.StatusCode == http.StatusBadRequest:
		var ue upstreamError
		if json.Unmarshal(body, &ue) == nil && ue.Error.Code != "" {
			return nil, &Error{http.StatusBadRequest, ue.Error.Code, ue.Error.Message}
		}
		return nil, &Error{http.StatusBadRequest, "invalid_request", "invalid search request"}
	case resp.StatusCode == http.StatusConflict:
		return nil, conflictError(body)
	case resp.StatusCode == http.StatusGatewayTimeout:
		return nil, ErrTimeout
	default:
		return nil, ErrUnavailable
	}
}

// conflictError maps the search service's 409s: no account, or an expired login.
func conflictError(body []byte) error {
	var ue upstreamError
	if json.Unmarshal(body, &ue) == nil && ue.Error.Code == "login_expired" {
		return ErrLoginExpired
	}
	return ErrNotConnected
}

// Lyrics returns the search service's lyrics JSON for a song as-is ({source, synced, lines|text}).
// ErrNoLyrics when there are none.
func (c *Client) Lyrics(ctx context.Context, videoID, title, artist string, durationSeconds int) (json.RawMessage, error) {
	q := url.Values{"videoId": {videoID}, "title": {title}, "artist": {artist}, "duration": {strconv.Itoa(max(0, durationSeconds))}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/lyrics?"+q.Encode(), nil)
	if err != nil {
		return nil, fmt.Errorf("build request: %w", err)
	}
	hc := &http.Client{Timeout: max(c.http.Timeout, 20*time.Second)} // two sources, maybe both
	resp, err := hc.Do(req)
	if err != nil {
		if isTimeout(err) {
			return nil, ErrTimeout
		}
		return nil, ErrUnavailable
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, ErrUnavailable
	}
	switch resp.StatusCode {
	case http.StatusOK:
		if !json.Valid(body) {
			return nil, ErrUnavailable
		}
		return body, nil
	case http.StatusNotFound:
		return nil, ErrNoLyrics
	case http.StatusBadRequest:
		return nil, &Error{http.StatusBadRequest, "invalid_request", "invalid lyrics request"}
	case http.StatusGatewayTimeout:
		return nil, ErrTimeout
	default:
		return nil, ErrUnavailable
	}
}

// ForYou returns tracks picked for the connected YouTube Music account (personalized autoplay).
// ErrNotConnected when no account is connected. Implements hub.ForYou.
func (c *Client) ForYou(ctx context.Context, limit int, exclude []string, allowVideos bool, style string) ([]room.Song, error) {
	q := url.Values{"limit": {strconv.Itoa(limit)}, "videos": {strconv.FormatBool(allowVideos)}}
	if style != "" {
		q.Set("style", style)
	}
	if len(exclude) > 0 {
		q.Set("exclude", strings.Join(exclude, ","))
	}
	songs, err := c.get(ctx, "/foryou", q)
	if err == nil {
		c.catalog.Record(songs)
	}
	return songs, err
}

func isTimeout(err error) bool {
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var te interface{ Timeout() bool }
	return errors.As(err, &te) && te.Timeout()
}

type playlistBody struct {
	Title string      `json:"title"`
	Songs []room.Song `json:"songs"`
	Total int         `json:"total"`
}

// LikeStatus reports whether the connected YouTube Music account likes videoID.
// ErrNotConnected without an account. Implements hub.Account.
// Ratings of a song on the connected account (host Like / Dislike).
const (
	RatingLike    = "like"
	RatingDislike = "dislike"
	RatingNone    = "none"
)

var ytRating = map[string]string{RatingLike: "LIKE", RatingDislike: "DISLIKE", RatingNone: "INDIFFERENT"}

// Rating is the connected account's rating of videoID: like, dislike or none. Implements hub.Account.
func (c *Client) Rating(ctx context.Context, videoID string) (string, error) {
	var out struct {
		Liked    bool `json:"liked"`
		Disliked bool `json:"disliked"`
	}
	err := c.callJSON(ctx, http.MethodGet, "/likestatus?"+url.Values{"videoId": {videoID}}.Encode(), nil, &out)
	switch {
	case err != nil:
		return RatingNone, err
	case out.Liked:
		return RatingLike, nil
	case out.Disliked:
		return RatingDislike, nil
	}
	return RatingNone, nil
}

// Rate likes, dislikes or clears the rating of videoID on the connected account. Implements hub.Account.
func (c *Client) Rate(ctx context.Context, videoID, rating string) error {
	yt, ok := ytRating[rating]
	if !ok {
		return fmt.Errorf("unknown rating %q", rating)
	}
	body, _ := json.Marshal(map[string]string{"videoId": videoID, "rating": yt})
	return c.callJSON(ctx, http.MethodPost, "/rate", body, nil)
}

// AddHistory adds a song to the connected account's YouTube Music watch history.
func (c *Client) AddHistory(ctx context.Context, videoID string) error {
	body, _ := json.Marshal(map[string]string{"videoId": videoID})
	return c.callJSON(ctx, http.MethodPost, "/history", body, nil)
}

// callJSON does one JSON request to the search service and decodes the reply into out (if set).
func (c *Client) callJSON(ctx context.Context, method, path string, body []byte, out any) error {
	var rd io.Reader
	if body != nil {
		rd = strings.NewReader(string(body))
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, rd)
	if err != nil {
		return fmt.Errorf("build request: %w", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		if isTimeout(err) {
			return ErrTimeout
		}
		return ErrUnavailable
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return ErrUnavailable
	}
	switch {
	case resp.StatusCode == http.StatusOK:
		if out != nil && json.Unmarshal(data, out) != nil {
			return ErrUnavailable
		}
		return nil
	case resp.StatusCode == http.StatusConflict:
		return conflictError(data)
	case resp.StatusCode == http.StatusGatewayTimeout:
		return ErrTimeout
	default:
		return ErrUnavailable
	}
}

// Playlist reads a public YouTube Music playlist (songs + official videos, same filtering as
// search) and records its tracks in the catalog. Implements hub.Importer.
func (c *Client) Playlist(ctx context.Context, playlistID string, limit int) (string, []room.Song, int, error) {
	return c.list(ctx, "/playlist", url.Values{"id": {playlistID}, "limit": {strconv.Itoa(limit)}}, "playlist_unavailable", "playlist not found")
}

// Mix reads the YouTube Music mix of one song (what a watch?v= link plays), the song first.
// Implements hub.Importer.
func (c *Client) Mix(ctx context.Context, videoID string, limit int) (string, []room.Song, int, error) {
	return c.list(ctx, "/mix", url.Values{"videoId": {videoID}, "limit": {strconv.Itoa(limit)}}, "mix_unavailable", "couldn't build a mix from that song")
}

func (c *Client) list(ctx context.Context, path string, q url.Values, notFoundCode, notFoundMsg string) (string, []room.Song, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path+"?"+q.Encode(), nil)
	if err != nil {
		return "", nil, 0, fmt.Errorf("build request: %w", err)
	}
	// Big playlists take longer than a search: allow up to 30 s regardless of the client timeout.
	hc := &http.Client{Timeout: max(c.http.Timeout, 30*time.Second)}
	resp, err := hc.Do(req)
	if err != nil {
		if isTimeout(err) {
			return "", nil, 0, ErrTimeout
		}
		return "", nil, 0, ErrUnavailable
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return "", nil, 0, ErrUnavailable
	}
	switch resp.StatusCode {
	case http.StatusOK:
		var p playlistBody
		if err := json.Unmarshal(body, &p); err != nil {
			return "", nil, 0, ErrUnavailable
		}
		c.catalog.Record(p.Songs)
		return p.Title, p.Songs, p.Total, nil
	case http.StatusBadRequest, http.StatusNotFound:
		var ue upstreamError
		if json.Unmarshal(body, &ue) == nil && ue.Error.Code != "" {
			return "", nil, 0, &Error{resp.StatusCode, ue.Error.Code, ue.Error.Message}
		}
		return "", nil, 0, &Error{resp.StatusCode, notFoundCode, notFoundMsg}
	case http.StatusGatewayTimeout:
		return "", nil, 0, ErrTimeout
	default:
		return "", nil, 0, ErrUnavailable
	}
}
