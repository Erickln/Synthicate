// Package room holds the room domain model, code/token helpers, and persistence.
package room

import (
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
)

// Song matches the search service's JSON shape.
type Song struct {
	VideoID         string `json:"videoId" bson:"videoId"`
	Title           string `json:"title" bson:"title"`
	Artist          string `json:"artist" bson:"artist"`
	Thumbnail       string `json:"thumbnail" bson:"thumbnail"`
	DurationSeconds int    `json:"durationSeconds" bson:"durationSeconds"`
	Kind            string `json:"kind" bson:"kind,omitempty"` // "song" (YT Music audio track) | "video" (official music video)
	// ArtistID: the first artist's YouTube Music channel ID (for links); empty when unknown.
	ArtistID string `json:"artistId,omitempty" bson:"artistId,omitempty"`
}

// Guest identifies who added a song. Guests are anonymous (UUID + optional nickname).
type Guest struct {
	GuestID  string `json:"guestId" bson:"guestId"`
	Nickname string `json:"nickname,omitempty" bson:"nickname,omitempty"`
}

// QueueItem is one entry in a room's queue. AddedBy is nil for autoplay items.
type QueueItem struct {
	ID         string    `bson:"id"`
	Song       Song      `bson:"song"`
	AddedBy    *Guest    `bson:"addedBy,omitempty"`
	Voters     []string  `bson:"voters"`
	IsAutoplay bool      `bson:"isAutoplay"`
	AddedAt    time.Time `bson:"addedAt"`
	Seq        int64     `bson:"seq"`      // per-room insertion order; final sort tie-break
	ByHost     bool      `bson:"byHost"`   // added (or promoted from autoplay) by the host: "Host pick"
	Pinned     bool      `bson:"pinned"`   // the host dragged it: it holds PinSlot regardless of votes
	PinSlot    int       `bson:"pinSlot"`  // 0-based queue position while pinned ("N songs from now")
	Imported   bool      `bson:"imported"` // from a playlist or mix import: starts at 0 votes
	// RemoveVoters: guest IDs voting to remove the song (vote-off); exclusive with Voters per guest.
	RemoveVoters []string `bson:"removeVoters"`
}

// Played is one song that already played in the party (the "Played" list). Failed songs aren't kept.
type Played struct {
	ItemID     string    `bson:"itemId"`
	Song       Song      `bson:"song"`
	AddedBy    *Guest    `bson:"addedBy,omitempty"`
	IsAutoplay bool      `bson:"isAutoplay"`
	ByHost     bool      `bson:"byHost"`
	Imported   bool      `bson:"imported"`
	PlayedAt   time.Time `bson:"playedAt"` // when it started playing
}

// Room is the persisted state of one party. It is never serialized to clients directly.
type Room struct {
	ID                bson.ObjectID  `bson:"_id,omitempty"`
	RoomCode          string         `bson:"roomCode"`
	HostTokenHash     string         `bson:"hostTokenHash"`
	Queue             []QueueItem    `bson:"queue"`
	NowPlaying        *QueueItem     `bson:"nowPlaying,omitempty"`
	LastPlayedVideoID string         `bson:"lastPlayedVideoId,omitempty"`
	RecentlyPlayed    []string       `bson:"recentlyPlayed"` // videoIds, oldest first; keeps radio from looping
	History           []Played       `bson:"history"`        // songs that played, oldest first (HistoryMax)
	PlayedCounts      map[string]int `bson:"playedCounts"`   // guestId -> songs played (fairness tie-break)
	BannedGuests      []string       `bson:"bannedGuests"`   // public IDs (see PublicID)
	Locked            bool           `bson:"locked"`
	Paused            bool           `bson:"paused"`
	NextSeq           int64          `bson:"nextSeq"`
	SongLimit         int            `bson:"songLimit"`    // max waiting songs per guest; 0 = unlimited (host exempt)
	Moderators        []string       `bson:"moderators"`   // public IDs the host promoted (this party only)
	HostPublicID      string         `bson:"hostPublicId"` // the host's public ID (moderators can't ban it)
	RejectVideos      bool           `bson:"rejectVideos"` // host turned "Accept Music Videos" off
	AutoplayHold      bool           `bson:"autoplayHold"` // queue was cleared: no autoplay until the next song or request
	// AutoplayStyle steers autoplay (AutoplayStyles); "" = familiar.
	AutoplayStyle string `bson:"autoplayStyle,omitempty"`
	// HostAudioOnly: music plays only on the host's device; guests get a jukebox remote.
	HostAudioOnly bool `bson:"hostAudioOnly"`
	// Disliked: songs the host disliked; autoplay never picks them again (DislikedMax).
	Disliked []string `bson:"disliked"`
	// VotedOff: songs the crowd voted off, videoId -> until when guests can't add them again.
	VotedOff map[string]time.Time `bson:"votedOff,omitempty"`
	// Playback timeline of NowPlaying, reported by the host: the position at PositionAt.
	PositionMs int64     `bson:"positionMs"`
	PositionAt time.Time `bson:"positionAt"`
	CreatedAt  time.Time `bson:"createdAt"`
	UpdatedAt  time.Time `bson:"updatedAt"`
	ExpiresAt  time.Time `bson:"expiresAt"`
}

// Clone returns a deep copy, safe to hand to another goroutine (e.g. the persister).
func (r *Room) Clone() *Room {
	c := *r
	c.Queue = make([]QueueItem, len(r.Queue))
	for i := range r.Queue {
		c.Queue[i] = r.Queue[i].clone()
	}
	if r.NowPlaying != nil {
		np := r.NowPlaying.clone()
		c.NowPlaying = &np
	}
	c.RecentlyPlayed = append([]string{}, r.RecentlyPlayed...)
	c.Disliked = append([]string{}, r.Disliked...)
	if r.VotedOff != nil {
		c.VotedOff = make(map[string]time.Time, len(r.VotedOff))
		for k, v := range r.VotedOff {
			c.VotedOff[k] = v
		}
	}
	c.History = make([]Played, len(r.History))
	for i, p := range r.History {
		if p.AddedBy != nil {
			g := *p.AddedBy
			p.AddedBy = &g
		}
		c.History[i] = p
	}
	c.BannedGuests = append([]string{}, r.BannedGuests...)
	c.Moderators = append([]string{}, r.Moderators...)
	c.PlayedCounts = make(map[string]int, len(r.PlayedCounts))
	for k, v := range r.PlayedCounts {
		c.PlayedCounts[k] = v
	}
	return &c
}

func (q QueueItem) clone() QueueItem {
	c := q
	c.Voters = append([]string{}, q.Voters...)
	c.RemoveVoters = append([]string{}, q.RemoveVoters...)
	if q.AddedBy != nil {
		g := *q.AddedBy
		c.AddedBy = &g
	}
	return c
}
