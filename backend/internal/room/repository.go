package room

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.mongodb.org/mongo-driver/v2/bson"
	"go.mongodb.org/mongo-driver/v2/mongo"
	"go.mongodb.org/mongo-driver/v2/mongo/options"

	"github.com/Erickln/Synthicate/backend/internal/store"
)

var (
	ErrNotFound      = errors.New("room not found")
	ErrCodeExhausted = errors.New("could not allocate a unique room code")
	maxCodeAttempts  = 10
)

// Repository persists rooms in MongoDB.
type Repository struct {
	coll    *mongo.Collection
	ttl     time.Duration
	genCode func() string
	now     func() time.Time
}

func NewRepository(db *mongo.Database, ttl time.Duration) *Repository {
	return &Repository{
		coll:    db.Collection(store.RoomsCollection),
		ttl:     ttl,
		genCode: GenerateCode,
		now:     func() time.Time { return time.Now().UTC() },
	}
}

// Create allocates a unique code, stores the room, and returns it along with the plaintext host token.
func (r *Repository) Create(ctx context.Context) (*Room, string, error) {
	token := NewHostToken()
	now := r.now().Truncate(time.Millisecond) // Mongo stores ms precision; keep responses consistent
	for range maxCodeAttempts {
		rm := &Room{
			ID:             bson.NewObjectID(),
			RoomCode:       r.genCode(),
			HostTokenHash:  HashToken(token),
			Queue:          []QueueItem{},
			RecentlyPlayed: []string{},
			History:        []Played{},
			Disliked:       []string{},
			PlayedCounts:   map[string]int{},
			BannedGuests:   []string{},
			CreatedAt:      now,
			UpdatedAt:      now,
			ExpiresAt:      now.Add(r.ttl),
		}
		_, err := r.coll.InsertOne(ctx, rm)
		if err == nil {
			return rm, token, nil
		}
		if !mongo.IsDuplicateKeyError(err) {
			return nil, "", fmt.Errorf("insert room: %w", err)
		}
	}
	return nil, "", ErrCodeExhausted
}

// GetByCode loads a room by its (normalized) code.
func (r *Repository) GetByCode(ctx context.Context, code string) (*Room, error) {
	var rm Room
	err := r.coll.FindOne(ctx, bson.M{"roomCode": code}).Decode(&rm)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("find room: %w", err)
	}
	return &rm, nil
}

// Save replaces the stored room with rm (matched by _id). It never upserts: if the document is
// gone (TTL-expired or closed), it returns ErrNotFound.
func (r *Repository) Save(ctx context.Context, rm *Room) error {
	res, err := r.coll.ReplaceOne(ctx, bson.M{"_id": rm.ID}, rm)
	if err != nil {
		return fmt.Errorf("save room: %w", err)
	}
	if res.MatchedCount == 0 {
		return ErrNotFound
	}
	return nil
}

// Delete removes a room (host closed it). Deleting a missing room is not an error.
func (r *Repository) Delete(ctx context.Context, code string) error {
	if _, err := r.coll.DeleteOne(ctx, bson.M{"roomCode": code}); err != nil {
		return fmt.Errorf("delete room: %w", err)
	}
	return nil
}

// FindActive returns the newest room that hasn't expired (single-room mode's "the party").
func (r *Repository) FindActive(ctx context.Context) (*Room, error) {
	var rm Room
	opts := options.FindOne().SetSort(bson.D{{Key: "createdAt", Value: -1}})
	err := r.coll.FindOne(ctx, bson.M{"expiresAt": bson.M{"$gt": r.now()}}, opts).Decode(&rm)
	if errors.Is(err, mongo.ErrNoDocuments) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("find active room: %w", err)
	}
	return &rm, nil
}

// SetHostTokenHash replaces a room's host token hash. Only call it for rooms the hub has not
// loaded (hub.RotateHostToken handles loaded ones), or the in-memory copy would overwrite it.
func (r *Repository) SetHostTokenHash(ctx context.Context, code, hash string) error {
	res, err := r.coll.UpdateOne(ctx, bson.M{"roomCode": code}, bson.M{"$set": bson.M{"hostTokenHash": hash}})
	if err != nil {
		return fmt.Errorf("set host token: %w", err)
	}
	if res.MatchedCount == 0 {
		return ErrNotFound
	}
	return nil
}

// Touch records activity: it bumps updatedAt and pushes expiresAt to now+TTL.
func (r *Repository) Touch(ctx context.Context, code string) error {
	now := r.now()
	res, err := r.coll.UpdateOne(ctx,
		bson.M{"roomCode": code},
		bson.M{"$set": bson.M{"updatedAt": now, "expiresAt": now.Add(r.ttl)}},
	)
	if err != nil {
		return fmt.Errorf("touch room: %w", err)
	}
	if res.MatchedCount == 0 {
		return ErrNotFound
	}
	return nil
}
