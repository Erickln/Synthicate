package room

import (
	"errors"
	"fmt"
	"testing"
	"time"
)

var t0 = time.Date(2026, 1, 1, 20, 0, 0, 0, time.UTC)

func newRoom() *Room {
	return &Room{RoomCode: "ABCD", Queue: []QueueItem{}, PlayedCounts: map[string]int{}, BannedGuests: []string{}}
}

func seqIDs() func() string {
	n := 0
	return func() string { n++; return fmt.Sprintf("item-%02d", n) }
}

func song(id string) Song {
	vid := (id + "___________")[:11]
	return Song{VideoID: vid, Title: "Song " + id, Artist: "Artist", DurationSeconds: 200, Thumbnail: "https://i.ytimg.com/vi/x/hq.jpg"}
}

func guest(id string) Actor { return Actor{GuestID: "guest-" + id, Nickname: id} }

var hostActor = Actor{GuestID: "guest-host", Nickname: "Host", IsHost: true}

func mustAdd(t *testing.T, r *Room, a Actor, s Song, at time.Time, ids func() string) {
	t.Helper()
	if err := r.AddSong(a, s, at, ids); err != nil {
		t.Fatalf("AddSong(%s, %s): %v", a.GuestID, s.VideoID, err)
	}
}

func wantCode(t *testing.T, err error, code string) {
	t.Helper()
	var re *RuleError
	if !errors.As(err, &re) || re.Code != code {
		t.Fatalf("err = %v, want code %q", err, code)
	}
}

func titles(r *Room) []string {
	out := make([]string, len(r.Queue))
	for i, it := range r.Queue {
		out[i] = it.Song.Title
	}
	return out
}

func eq(a, b []string) bool { return fmt.Sprint(a) == fmt.Sprint(b) }

func TestSortVotesThenFairnessThenAge(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("a1"), t0, ids)
	mustAdd(t, r, guest("b"), song("b1"), t0.Add(time.Second), ids)
	mustAdd(t, r, guest("c"), song("c1"), t0.Add(2*time.Second), ids)
	// All 1 vote; same played counts -> oldest first.
	if got := titles(r); !eq(got, []string{"Song a1", "Song b1", "Song c1"}) {
		t.Fatalf("age order: %v", got)
	}
	// Guest a has had 2 songs played, b has had 1, c none -> fairness beats age on ties.
	r.PlayedCounts["guest-a"] = 2
	r.PlayedCounts["guest-b"] = 1
	r.SortQueue()
	if got := titles(r); !eq(got, []string{"Song c1", "Song b1", "Song a1"}) {
		t.Fatalf("fairness order: %v", got)
	}
	// Votes beat fairness.
	if _, err := r.ToggleVote("guest-x", r.Queue[2].ID); err != nil { // a1 gets a 2nd vote
		t.Fatal(err)
	}
	if got := titles(r); !eq(got, []string{"Song a1", "Song c1", "Song b1"}) {
		t.Fatalf("vote order: %v", got)
	}
}

func TestAutoplayAlwaysBelowRealRequests(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	r.AddAutoplay([]Song{song("r1"), song("r2")}, t0, ids, 5)
	mustAdd(t, r, guest("a"), song("a1"), t0.Add(time.Minute), ids)
	// Give an autoplay item lots of votes: it must still sort after the real request.
	for _, g := range []string{"x", "y", "z"} {
		if _, err := r.ToggleVote("guest-"+g, r.Queue[2].ID); err != nil {
			t.Fatal(err)
		}
	}
	if got := titles(r); !eq(got, []string{"Song a1", "Song r2", "Song r1"}) {
		t.Fatalf("order: %v (autoplay with votes sorts above other autoplay, below real)", got)
	}
}

func TestAddDuplicateCountsAsUpvote(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("s"), t0, ids)
	mustAdd(t, r, guest("b"), song("s"), t0, ids)
	if len(r.Queue) != 1 || len(r.Queue[0].Voters) != 2 {
		t.Fatalf("queue=%+v", r.Queue)
	}
	if r.Queue[0].AddedBy.GuestID != "guest-a" {
		t.Error("original adder should be kept")
	}
	wantCode(t, r.AddSong(guest("b"), song("s"), t0, ids), CodeAlreadyVoted)
	wantCode(t, r.AddSong(guest("a"), song("s"), t0, ids), CodeAlreadyVoted)
}

func TestCapOfThreePendingSongs(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	for i := 1; i <= 3; i++ {
		mustAdd(t, r, guest("a"), song(fmt.Sprintf("a%d", i)), t0, ids)
	}
	wantCode(t, r.AddSong(guest("a"), song("a4"), t0, ids), CodeCapReached)

	// Upvoting someone else's song isn't capped.
	mustAdd(t, r, guest("b"), song("b1"), t0, ids)
	mustAdd(t, r, guest("a"), song("b1"), t0, ids)

	// Autoplay items don't count toward the cap.
	r.AddAutoplay([]Song{song("r1")}, t0, ids, 5)
	if r.PendingCount("guest-a") != 3 {
		t.Fatalf("pending = %d", r.PendingCount("guest-a"))
	}

	// Once one of a's songs plays, a can add again.
	for r.NowPlaying == nil || r.NowPlaying.AddedBy == nil || r.NowPlaying.AddedBy.GuestID != "guest-a" {
		r.Advance(false)
	}
	mustAdd(t, r, guest("a"), song("a4"), t0, ids)

	// Host is exempt.
	for i := 1; i <= 5; i++ {
		mustAdd(t, r, hostActor, song(fmt.Sprintf("h%d", i)), t0, ids)
	}
}

func TestLockBlocksAddsNotVotes(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("a1"), t0, ids)
	r.Locked = true
	wantCode(t, r.AddSong(guest("b"), song("b1"), t0, ids), CodeQueueLocked)
	// Upvote-by-add and toggle_vote still work while locked.
	mustAdd(t, r, guest("b"), song("a1"), t0, ids)
	if _, err := r.ToggleVote("guest-c", r.Queue[0].ID); err != nil {
		t.Fatal(err)
	}
	if len(r.Queue[0].Voters) != 3 {
		t.Fatalf("voters = %v", r.Queue[0].Voters)
	}
	// Host can still add.
	mustAdd(t, r, hostActor, song("h1"), t0, ids)
}

func TestAlreadyPlaying(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("a1"), t0, ids)
	r.Advance(false)
	wantCode(t, r.AddSong(guest("b"), song("a1"), t0, ids), CodeAlreadyPlaying)
}

func TestAddPromotesAutoplayItem(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	r.AddAutoplay([]Song{song("r1")}, t0, ids, 5)
	mustAdd(t, r, guest("a"), song("r1"), t0.Add(time.Minute), ids)
	it := r.Queue[0]
	if it.IsAutoplay || it.AddedBy == nil || it.AddedBy.GuestID != "guest-a" || len(it.Voters) != 1 {
		t.Fatalf("not promoted: %+v", it)
	}
	if r.PendingCount("guest-a") != 1 {
		t.Error("promoted song should count toward the cap")
	}
	// Promotion is subject to the cap.
	r2 := newRoom()
	r2.AddAutoplay([]Song{song("r1")}, t0, ids, 5)
	for i := 1; i <= 3; i++ {
		mustAdd(t, r2, guest("a"), song(fmt.Sprintf("a%d", i)), t0, ids)
	}
	wantCode(t, r2.AddSong(guest("a"), song("r1"), t0, ids), CodeCapReached)
}

func TestToggleVote(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("a1"), t0, ids)
	id := r.Queue[0].ID
	if on, _ := r.ToggleVote("guest-b", id); !on || len(r.Queue[0].Voters) != 2 {
		t.Fatalf("vote on: %v", r.Queue[0].Voters)
	}
	if on, _ := r.ToggleVote("guest-b", id); on || len(r.Queue[0].Voters) != 1 {
		t.Fatalf("vote off: %v", r.Queue[0].Voters)
	}
	// The adder can withdraw their own vote too.
	if on, _ := r.ToggleVote("guest-a", id); on || len(r.Queue[0].Voters) != 0 {
		t.Fatalf("adder vote off: %v", r.Queue[0].Voters)
	}
	_, err := r.ToggleVote("guest-b", "missing")
	wantCode(t, err, CodeItemNotFound)
}

func TestAdvanceUpdatesCountsSeedAndRecent(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("a1"), t0, ids)
	mustAdd(t, r, guest("b"), song("b1"), t0.Add(time.Second), ids)

	if prev := r.Advance(false); prev != nil {
		t.Fatal("nothing was playing")
	}
	if r.NowPlaying.Song.Title != "Song a1" || r.PlayedCounts["guest-a"] != 1 {
		t.Fatalf("now=%v counts=%v", r.NowPlaying, r.PlayedCounts)
	}
	if r.RadioSeed() != song("a1").VideoID {
		t.Errorf("seed should be the current song")
	}
	r.Paused = true
	prev := r.Advance(false)
	if prev.Song.Title != "Song a1" || r.NowPlaying.Song.Title != "Song b1" || r.Paused {
		t.Fatalf("prev=%v now=%v paused=%v", prev, r.NowPlaying, r.Paused)
	}
	if r.LastPlayedVideoID != song("a1").VideoID || !eq(r.RecentlyPlayed, []string{song("a1").VideoID}) {
		t.Errorf("last=%q recent=%v", r.LastPlayedVideoID, r.RecentlyPlayed)
	}
	r.Advance(false)
	if r.NowPlaying != nil || r.RadioSeed() != song("b1").VideoID {
		t.Errorf("after queue drained: now=%v seed=%q", r.NowPlaying, r.RadioSeed())
	}
}

func TestAdvanceFailedRefundsAndIsNotSeed(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("ok"), t0, ids)
	mustAdd(t, r, guest("b"), song("bad"), t0.Add(time.Second), ids)
	r.Advance(false) // ok plays
	r.Advance(false) // ok ends (seed=ok), bad starts
	if r.PlayedCounts["guest-b"] != 1 {
		t.Fatal("precondition")
	}
	prev := r.Advance(true) // bad fails to embed
	if prev.Song.Title != "Song bad" || r.PlayedCounts["guest-b"] != 0 {
		t.Errorf("refund: prev=%v counts=%v", prev, r.PlayedCounts)
	}
	if r.LastPlayedVideoID != song("ok").VideoID {
		t.Errorf("failed song became seed: %q", r.LastPlayedVideoID)
	}
	if !eq(r.RecentlyPlayed, []string{song("ok").VideoID, song("bad").VideoID}) {
		t.Errorf("recent=%v (failed songs are recorded so radio won't re-suggest them)", r.RecentlyPlayed)
	}
}

func TestRecentlyPlayedCappedAndDeduped(t *testing.T) {
	r := newRoom()
	for i := 0; i < RecentlyPlayedMax+10; i++ {
		r.pushRecent(fmt.Sprintf("v%d", i))
	}
	r.pushRecent("v55")
	if len(r.RecentlyPlayed) != RecentlyPlayedMax || r.RecentlyPlayed[len(r.RecentlyPlayed)-1] != "v55" {
		t.Fatalf("len=%d last=%s", len(r.RecentlyPlayed), r.RecentlyPlayed[len(r.RecentlyPlayed)-1])
	}
}

func TestAddAutoplaySkipsDupesRecentAndInvalid(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("queued"), t0, ids)
	mustAdd(t, r, guest("a"), song("playing"), t0, ids)
	r.Advance(false) // "queued" plays (older)
	r.RecentlyPlayed = []string{song("recent").VideoID}
	bad := song("bad")
	bad.DurationSeconds = 9999
	n := r.AddAutoplay([]Song{song("queued"), song("playing"), song("recent"), bad, song("new1"), song("new2"), song("new3")}, t0, ids, 2)
	if n != 2 {
		t.Fatalf("added %d, want 2 (max)", n)
	}
	if got := titles(r); !eq(got, []string{"Song playing", "Song new1", "Song new2"}) {
		t.Fatalf("queue = %v", got)
	}
	for _, it := range r.Queue[1:] {
		if !it.IsAutoplay || it.AddedBy != nil || len(it.Voters) != 0 {
			t.Errorf("bad autoplay item %+v", it)
		}
	}
}

func TestBanRemovesSongsAndVotes(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("troll"), song("t1"), t0, ids)
	mustAdd(t, r, guest("troll"), song("t2"), t0, ids)
	mustAdd(t, r, guest("a"), song("a1"), t0, ids)
	mustAdd(t, r, guest("troll"), song("a1"), t0, ids) // troll upvotes a1
	r.AddAutoplay([]Song{song("r1")}, t0, ids, 5)
	if _, err := r.ToggleVote("guest-troll", r.Queue[len(r.Queue)-1].ID); err != nil {
		t.Fatal(err)
	}

	pid := PublicID("ABCD", "guest-troll")
	r.Ban(pid)
	r.Ban(pid) // idempotent
	if got := titles(r); !eq(got, []string{"Song a1", "Song r1"}) {
		t.Fatalf("queue after ban = %v", got)
	}
	for _, it := range r.Queue {
		for _, v := range it.Voters {
			if v == "guest-troll" {
				t.Errorf("troll vote left on %s", it.Song.Title)
			}
		}
	}
	if !r.IsBanned("guest-troll") || r.IsBanned("guest-a") || len(r.BannedGuests) != 1 {
		t.Errorf("banned=%v", r.BannedGuests)
	}
}

func TestRemoveItem(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("a1"), t0, ids)
	if err := r.RemoveItem(r.Queue[0].ID); err != nil || len(r.Queue) != 0 {
		t.Fatalf("err=%v queue=%v", err, r.Queue)
	}
	wantCode(t, r.RemoveItem("nope"), CodeItemNotFound)
}

func TestValidateSong(t *testing.T) {
	good := song("x")
	if err := ValidateSong(good); err != nil {
		t.Fatal(err)
	}
	mods := map[string]func(*Song){
		"short id":      func(s *Song) { s.VideoID = "abc" },
		"bad id chars":  func(s *Song) { s.VideoID = "abc def ghi" },
		"empty title":   func(s *Song) { s.Title = "  " },
		"long title":    func(s *Song) { s.Title = string(make([]rune, 201)) },
		"zero duration": func(s *Song) { s.DurationSeconds = 0 },
		"too long":      func(s *Song) { s.DurationSeconds = 601 },
		"http thumb":    func(s *Song) { s.Thumbnail = "http://i.ytimg.com/x.jpg" },
		"foreign thumb": func(s *Song) { s.Thumbnail = "https://evil.example.com/x.jpg" },
		"lookalike":     func(s *Song) { s.Thumbnail = "https://googleusercontent.com.evil.io/x.jpg" },
	}
	for name, mod := range mods {
		s := good
		mod(&s)
		var re *RuleError
		if err := ValidateSong(s); !errors.As(err, &re) || re.Code != CodeInvalidSong {
			t.Errorf("%s: err = %v", name, err)
		}
	}
	for _, ok := range []string{"", "https://yt3.googleusercontent.com/abc=w544-h544", "https://lh3.googleusercontent.com/x", "https://yt3.ggpht.com/x"} {
		s := good
		s.Thumbnail = ok
		if err := ValidateSong(s); err != nil {
			t.Errorf("thumb %q rejected: %v", ok, err)
		}
	}
}

func TestCloneIsDeep(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("a1"), t0, ids)
	mustAdd(t, r, guest("a"), song("a2"), t0, ids)
	r.Advance(false)
	r.PlayedCounts["x"] = 1
	c := r.Clone()
	c.Queue[0].Voters[0] = "changed"
	c.Queue[0].AddedBy.Nickname = "changed"
	c.NowPlaying.Song.Title = "changed"
	c.PlayedCounts["x"] = 99
	c.RecentlyPlayed = append(c.RecentlyPlayed, "v")
	if r.Queue[0].Voters[0] == "changed" || r.Queue[0].AddedBy.Nickname == "changed" ||
		r.NowPlaying.Song.Title == "changed" || r.PlayedCounts["x"] != 1 || len(r.RecentlyPlayed) != 0 {
		t.Fatal("clone shares memory with original")
	}
}

func TestPublicIDStableAndRoomScoped(t *testing.T) {
	a := PublicID("ABCD", "guest-1")
	if len(a) != 12 || a != PublicID("ABCD", "guest-1") || a == PublicID("WXYZ", "guest-1") || a == PublicID("ABCD", "guest-2") {
		t.Fatalf("PublicID not stable/scoped: %s", a)
	}
}

func TestSameMillisecondAddsKeepInsertionOrder(t *testing.T) {
	r := newRoom()
	// Random-looking IDs that would sort the "wrong" way if ID were the tie-break.
	idList := []string{"zzz", "aaa", "mmm"}
	n := 0
	ids := func() string { n++; return idList[n-1] }
	for _, s := range []string{"first", "second", "third"} {
		mustAdd(t, r, guest(s), song(s), t0, ids) // identical timestamps
	}
	if got := titles(r); !eq(got, []string{"Song first", "Song second", "Song third"}) {
		t.Fatalf("order = %v", got)
	}
}
