package store_test

import (
	"context"
	"testing"

	"github.com/Erickln/Synthicate/backend/internal/store"
	"github.com/Erickln/Synthicate/backend/internal/store/storetest"
)

func TestEnsureIndexes(t *testing.T) {
	db := storetest.DB(t)
	ctx := context.Background()

	// Idempotent: running twice must not fail.
	for i := 0; i < 2; i++ {
		if err := store.EnsureIndexes(ctx, db); err != nil {
			t.Fatalf("EnsureIndexes run %d: %v", i+1, err)
		}
	}

	specs, err := db.Collection(store.RoomsCollection).Indexes().ListSpecifications(ctx)
	if err != nil {
		t.Fatalf("list indexes: %v", err)
	}
	byName := map[string]bool{}
	for _, s := range specs {
		byName[s.Name] = true
		switch s.Name {
		case "roomCode_unique":
			if s.Unique == nil || !*s.Unique {
				t.Errorf("roomCode index is not unique")
			}
		case "expiresAt_ttl":
			if s.ExpireAfterSeconds == nil || *s.ExpireAfterSeconds != 0 {
				t.Errorf("expiresAt TTL: expireAfterSeconds = %v, want 0", s.ExpireAfterSeconds)
			}
		}
	}
	for _, name := range []string{"roomCode_unique", "expiresAt_ttl"} {
		if !byName[name] {
			t.Errorf("index %q missing; have %v", name, byName)
		}
	}
}
