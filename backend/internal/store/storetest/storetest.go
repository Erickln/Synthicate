// Package storetest provides a throwaway MongoDB database for tests.
//
// Tests that need Mongo call DB(t); they are skipped unless MONGO_TEST_URI is set
// (e.g. mongodb://localhost:27018 against a local `mongo:8` container). Never point it at Atlas.
package storetest

import (
	"context"
	"fmt"
	"math/rand/v2"
	"os"
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/v2/mongo"

	"github.com/Erickln/DemocraJam/backend/internal/store"
)

// DB returns a uniquely named database that is dropped when the test finishes.
func DB(t *testing.T) *mongo.Database {
	t.Helper()
	uri := os.Getenv("MONGO_TEST_URI")
	if uri == "" {
		t.Skip("MONGO_TEST_URI not set; skipping Mongo integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	client, err := store.Connect(ctx, uri)
	if err != nil {
		t.Fatalf("connect test mongo: %v", err)
	}
	db := client.Database(fmt.Sprintf("democrajam_test_%d_%d", time.Now().UnixNano(), rand.IntN(1e6)))
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = db.Drop(ctx)
		_ = client.Disconnect(ctx)
	})
	return db
}
