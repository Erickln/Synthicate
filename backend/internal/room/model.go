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
}

// Room is the persisted state of one party. It is never serialized to clients directly.
type Room struct {
	ID                bson.ObjectID  `bson:"_id,omitempty"`
	RoomCode          string         `bson:"roomCode"`
	HostTokenHash     string         `bson:"hostTokenHash"`
	Queue             []QueueItem    `bson:"queue"`
	NowPlaying        *QueueItem     `bson:"nowPlaying,omitempty"`
	LastPlayedVideoID string         `bson:"lastPlayedVideoId,omitempty"`
	PlayedCounts      map[string]int `bson:"playedCounts"`
	BannedGuests      []string       `bson:"bannedGuests"`
	Locked            bool           `bson:"locked"`
	Paused            bool           `bson:"paused"`
	CreatedAt         time.Time      `bson:"createdAt"`
	UpdatedAt         time.Time      `bson:"updatedAt"`
	ExpiresAt         time.Time      `bson:"expiresAt"`
}
