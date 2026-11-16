package room

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/Erickln/Synthicate/backend/internal/store"
	"github.com/Erickln/Synthicate/backend/internal/store/storetest"
)

func TestGenerateCodeAlphabetAndLength(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 10000; i++ {
		c := GenerateCode()
		if len(c) != CodeLength {
			t.Fatalf("code %q has length %d", c, len(c))
		}
		if strings.ContainsAny(c, "O0I1L") {
			t.Fatalf("code %q contains an ambiguous character", c)
		}
		if !ValidCode(c) {
			t.Fatalf("generated code %q fails ValidCode", c)
		}
		seen[c] = true
	}
	// 31^4 ≈ 923k codes; 10k draws should be overwhelmingly distinct.
	if len(seen) < 9900 {
		t.Errorf("only %d distinct codes in 10000 draws", len(seen))
	}
}

func TestValidAndNormalizeCode(t *testing.T) {
	cases := map[string]bool{"ABCD": true, "A2B3": true, "abcd": false, "ABC": false, "ABCDE": false, "AB0D": false, "ABOD": false, "AB D": false}
	for in, want := range cases {
		if got := ValidCode(in); got != want {
			t.Errorf("ValidCode(%q) = %v, want %v", in, got, want)
		}
	}
	if got := NormalizeCode("  ab2d "); got != "AB2D" {
		t.Errorf("NormalizeCode = %q", got)
	}
}

func TestHostToken(t *testing.T) {
	a, b := NewHostToken(), NewHostToken()
	if a == b || len(a) < 40 {
		t.Fatalf("tokens not random/long enough: %q %q", a, b)
	}
	h := HashToken(a)
	if h == a || len(h) != 64 {
		t.Fatalf("bad hash %q", h)
	}
	if !VerifyToken(a, h) {
		t.Error("VerifyToken rejected the right token")
	}
	if VerifyToken(b, h) || VerifyToken("", h) || VerifyToken(a, "") {
		t.Error("VerifyToken accepted a wrong/empty token")
	}
}

func newTestRepo(t *testing.T) *Repository {
	t.Helper()
	db := storetest.DB(t)
	if err := store.EnsureIndexes(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	return NewRepository(db, 12*time.Hour)
}

func TestRepositoryCreateAndGet(t *testing.T) {
	repo := newTestRepo(t)
	ctx := context.Background()

	rm, token, err := repo.Create(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if !ValidCode(rm.RoomCode) || !VerifyToken(token, rm.HostTokenHash) {
		t.Fatalf("bad room: code=%q", rm.RoomCode)
	}
	if got := rm.ExpiresAt.Sub(rm.CreatedAt); got != 12*time.Hour {
		t.Errorf("expiresAt - createdAt = %v, want 12h", got)
	}

	got, err := repo.GetByCode(ctx, rm.RoomCode)
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != rm.ID || got.HostTokenHash != rm.HostTokenHash {
		t.Errorf("round-trip mismatch")
	}
	if got.Queue == nil || got.PlayedCounts == nil || got.BannedGuests == nil {
		t.Errorf("collections should be initialized, got %+v", got)
	}

	if _, err := repo.GetByCode(ctx, "ZZZZ"); !errors.Is(err, ErrNotFound) {
		t.Errorf("GetByCode(missing) err = %v, want ErrNotFound", err)
	}
}

func TestRepositoryRetriesOnDuplicateCode(t *testing.T) {
	repo := newTestRepo(t)
	ctx := context.Background()

	repo.genCode = func() string { return "AAAA" }
	if _, _, err := repo.Create(ctx); err != nil {
		t.Fatal(err)
	}

	// Next generator yields the taken code twice, then a free one.
	seq := []string{"AAAA", "AAAA", "BBBB"}
	calls := 0
	repo.genCode = func() string { c := seq[calls]; calls++; return c }
	rm, _, err := repo.Create(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if rm.RoomCode != "BBBB" || calls != 3 {
		t.Errorf("got code %q after %d calls, want BBBB after 3", rm.RoomCode, calls)
	}

	// Always colliding -> ErrCodeExhausted.
	repo.genCode = func() string { return "AAAA" }
	if _, _, err := repo.Create(ctx); !errors.Is(err, ErrCodeExhausted) {
		t.Errorf("err = %v, want ErrCodeExhausted", err)
	}
}

func TestRepositoryTouchExtendsExpiry(t *testing.T) {
	repo := newTestRepo(t)
	ctx := context.Background()

	base := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	repo.now = func() time.Time { return base }
	rm, _, err := repo.Create(ctx)
	if err != nil {
		t.Fatal(err)
	}

	repo.now = func() time.Time { return base.Add(3 * time.Hour) }
	if err := repo.Touch(ctx, rm.RoomCode); err != nil {
		t.Fatal(err)
	}
	got, err := repo.GetByCode(ctx, rm.RoomCode)
	if err != nil {
		t.Fatal(err)
	}
	if want := base.Add(15 * time.Hour); !got.ExpiresAt.Equal(want) {
		t.Errorf("expiresAt = %v, want %v", got.ExpiresAt, want)
	}
	if !got.CreatedAt.Equal(base) {
		t.Errorf("createdAt changed to %v", got.CreatedAt)
	}
	if err := repo.Touch(ctx, "ZZZZ"); !errors.Is(err, ErrNotFound) {
		t.Errorf("Touch(missing) err = %v, want ErrNotFound", err)
	}
}

func TestRepositorySaveAndDelete(t *testing.T) {
	repo := newTestRepo(t)
	ctx := context.Background()
	rm, _, err := repo.Create(ctx)
	if err != nil {
		t.Fatal(err)
	}
	ids := seqIDs()
	if err := rm.AddSong(Actor{GuestID: "guest-a", Nickname: "A"}, song("s1"), t0, ids); err != nil {
		t.Fatal(err)
	}
	rm.Advance(false)
	rm.Locked = true
	if err := repo.Save(ctx, rm); err != nil {
		t.Fatal(err)
	}
	got, err := repo.GetByCode(ctx, rm.RoomCode)
	if err != nil {
		t.Fatal(err)
	}
	if got.NowPlaying == nil || got.NowPlaying.Song.VideoID != song("s1").VideoID || !got.Locked ||
		got.PlayedCounts["guest-a"] != 1 || got.NowPlaying.AddedBy.Nickname != "A" || got.NextSeq != 1 {
		t.Fatalf("round-trip mismatch: %+v", got)
	}

	if err := repo.Delete(ctx, rm.RoomCode); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.GetByCode(ctx, rm.RoomCode); !errors.Is(err, ErrNotFound) {
		t.Errorf("after delete: %v", err)
	}
	if err := repo.Save(ctx, rm); !errors.Is(err, ErrNotFound) {
		t.Errorf("Save on deleted room: %v, want ErrNotFound (no upsert)", err)
	}
	if err := repo.Delete(ctx, rm.RoomCode); err != nil {
		t.Errorf("second delete: %v", err)
	}
}

func TestRepositoryFindActiveAndSetHostToken(t *testing.T) {
	repo := newTestRepo(t)
	ctx := context.Background()
	if _, err := repo.FindActive(ctx); !errors.Is(err, ErrNotFound) {
		t.Fatalf("empty: %v", err)
	}
	base := time.Now().UTC()
	repo.now = func() time.Time { return base }
	older, _, _ := repo.Create(ctx)
	repo.now = func() time.Time { return base.Add(time.Minute) }
	newer, _, _ := repo.Create(ctx)
	got, err := repo.FindActive(ctx)
	if err != nil || got.RoomCode != newer.RoomCode {
		t.Fatalf("newest = %v %v (older %s)", got, err, older.RoomCode)
	}
	// Expired rooms don't count.
	repo.now = func() time.Time { return base.Add(13 * time.Hour) }
	if _, err := repo.FindActive(ctx); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired: %v", err)
	}
	repo.now = func() time.Time { return base.Add(time.Minute) }
	tok := NewHostToken()
	if err := repo.SetHostTokenHash(ctx, newer.RoomCode, HashToken(tok)); err != nil {
		t.Fatal(err)
	}
	got, _ = repo.GetByCode(ctx, newer.RoomCode)
	if !VerifyToken(tok, got.HostTokenHash) {
		t.Fatal("hash not updated")
	}
	if err := repo.SetHostTokenHash(ctx, "ZZZZ", "x"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing room: %v", err)
	}
}
