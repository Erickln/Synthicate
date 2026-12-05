package room

import (
	"errors"
	"fmt"
	"slices"
	"strings"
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

func TestVotesBeatTier(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	r.AddAutoplay([]Song{song("r1"), song("r2")}, t0, ids, 5)
	r.AddImported([]Song{song("i1")}, hostActor, t0.Add(time.Second), ids, 10)
	mustAdd(t, r, guest("a"), song("a1"), t0.Add(time.Minute), ids)
	// Tiers break vote ties: the 1-vote request, the 0-vote import, then 0-vote autoplay.
	if got := titles(r); !eq(got, []string{"Song a1", "Song i1", "Song r1", "Song r2"}) {
		t.Fatalf("tie order: %v", got)
	}
	// An upvoted autoplay song passes the 0-vote import...
	r2 := r.Queue[3].ID
	if _, err := r.ToggleVote("guest-x", r2); err != nil {
		t.Fatal(err)
	}
	if got := titles(r); !eq(got, []string{"Song a1", "Song r2", "Song i1", "Song r1"}) {
		t.Fatalf("1-vote autoplay vs 1-vote request: %v", got)
	}
	// ...and with more votes than the request it goes first.
	if _, err := r.ToggleVote("guest-y", r2); err != nil {
		t.Fatal(err)
	}
	if got := titles(r); !eq(got, []string{"Song r2", "Song a1", "Song i1", "Song r1"}) {
		t.Fatalf("2-vote autoplay: %v", got)
	}
	if !r.Queue[0].IsAutoplay {
		t.Fatal("voting must not turn autoplay into a request")
	}
}

func TestPinsHoldOverVotes(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("a1"), t0, ids)
	r.AddAutoplay([]Song{song("r1")}, t0, ids, 5)
	r.AddImported([]Song{song("i1")}, hostActor, t0, ids, 10)
	if err := r.MoveItem(r.Queue[2].ID, 0); err != nil { // pin the autoplay song (last) to the top
		t.Fatal(err)
	}
	for _, g := range []string{"x", "y"} {
		if _, err := r.ToggleVote("guest-"+g, r.Queue[2].ID); err != nil { // the import gets 2 votes
			t.Fatal(err)
		}
	}
	if got := titles(r); !eq(got, []string{"Song r1", "Song i1", "Song a1"}) {
		t.Fatalf("pinned keeps slot 0, votes order the rest: %v", got)
	}
}

func TestImportsStartAtZeroAndAnyoneCanVote(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	r.AddImported([]Song{song("i1"), song("i2")}, hostActor, t0, ids, 10)
	if it := r.Queue[0]; len(it.Voters) != 0 || !it.Imported {
		t.Fatalf("import item = %+v", it)
	}
	// The importer (host) votes like anyone else, by toggling or by adding the same song.
	if voted, err := r.ToggleVote("guest-host", r.Queue[1].ID); err != nil || !voted {
		t.Fatalf("host vote on own import: %v %v", voted, err)
	}
	if r.Queue[0].Song.Title != "Song i2" || len(r.Queue[0].Voters) != 1 {
		t.Fatalf("voted import first: %+v", r.Queue[0])
	}
	mustAdd(t, r, hostActor, song("i1"), t0, ids) // re-adding = upvote
	mustAdd(t, r, guest("a"), song("i1"), t0, ids)
	if r.Queue[0].Song.Title != "Song i1" || len(r.Queue[0].Voters) != 2 || !r.Queue[0].Imported {
		t.Fatalf("votes add up and the song stays imported: %+v", r.Queue[0])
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

func TestSongLimit(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	// Default: unlimited.
	for i := 1; i <= 6; i++ {
		mustAdd(t, r, guest("a"), song(fmt.Sprintf("a%d", i)), t0, ids)
	}
	if r.PendingCount("guest-a") != 6 {
		t.Fatalf("pending = %d", r.PendingCount("guest-a"))
	}

	// Host sets 2: a has 6 waiting -> nothing removed, but new adds are blocked.
	if err := r.SetSongLimit(2); err != nil {
		t.Fatal(err)
	}
	if len(r.Queue) != 6 {
		t.Fatal("lowering the limit must not remove songs")
	}
	err := r.AddSong(guest("a"), song("a7"), t0, ids)
	wantCode(t, err, CodeCapReached)
	if !strings.Contains(err.Error(), "2 waiting") {
		t.Errorf("message should name the limit: %v", err)
	}

	// Another guest gets 2, not 3.
	mustAdd(t, r, guest("b"), song("b1"), t0, ids)
	mustAdd(t, r, guest("b"), song("b2"), t0, ids)
	wantCode(t, r.AddSong(guest("b"), song("b3"), t0, ids), CodeCapReached)

	// Upvoting is never limited; autoplay items don't count; the host is exempt.
	mustAdd(t, r, guest("b"), song("a1"), t0, ids)
	r.AddAutoplay([]Song{song("r1")}, t0, ids, 5)
	if r.PendingCount("guest-b") != 2 {
		t.Fatalf("pending b = %d", r.PendingCount("guest-b"))
	}
	for i := 1; i <= 5; i++ {
		mustAdd(t, r, hostActor, song(fmt.Sprintf("h%d", i)), t0, ids)
	}

	// Once one of b's songs plays, b can add again.
	for r.NowPlaying == nil || r.NowPlaying.AddedBy == nil || r.NowPlaying.AddedBy.GuestID != "guest-b" {
		r.Advance(false)
	}
	mustAdd(t, r, guest("b"), song("b3"), t0, ids)

	// Back to unlimited.
	if err := r.SetSongLimit(0); err != nil {
		t.Fatal(err)
	}
	mustAdd(t, r, guest("a"), song("a7"), t0, ids)

	// Only the offered values are accepted.
	for _, bad := range []int{-1, 4, 11, 100} {
		wantCode(t, r.SetSongLimit(bad), CodeInvalidLimit)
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
	r2.SongLimit = 3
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

// ---- Phase 7: pins and host picks ----

// queueWith builds a room with songs s1..sN added by distinct guests, then gives song k k-1 extra
// votes so the vote order is sN, ..., s1 (most votes first) unless pins say otherwise.
func votedRoom(t *testing.T, n int) (*Room, func() string) {
	t.Helper()
	r := newRoom()
	ids := seqIDs()
	for i := 1; i <= n; i++ {
		mustAdd(t, r, guest(fmt.Sprintf("g%d", i)), song(fmt.Sprintf("s%d", i)), t0.Add(time.Duration(i)*time.Second), ids)
	}
	for i := 1; i <= n; i++ {
		for v := 1; v < i; v++ {
			if _, err := r.ToggleVote(fmt.Sprintf("voter-%d-%d", i, v), r.Queue[r.indexByVideo(song(fmt.Sprintf("s%d", i)).VideoID)].ID); err != nil {
				t.Fatal(err)
			}
		}
	}
	return r, ids
}

func idOf(r *Room, name string) string { return r.Queue[r.indexByVideo(song(name).VideoID)].ID }

func TestPinHoldsSlotAgainstVotes(t *testing.T) {
	r, _ := votedRoom(t, 4) // vote order: s4 s3 s2 s1
	if got := titles(r); !eq(got, []string{"Song s4", "Song s3", "Song s2", "Song s1"}) {
		t.Fatalf("precondition: %v", got)
	}
	// Host drags the least-voted song to the top.
	if err := r.MoveItem(idOf(r, "s1"), 0); err != nil {
		t.Fatal(err)
	}
	if got := titles(r); !eq(got, []string{"Song s1", "Song s4", "Song s3", "Song s2"}) {
		t.Fatalf("after move: %v", got)
	}
	// Lots of votes for s2 reorder the unpinned songs only.
	for v := 0; v < 10; v++ {
		if _, err := r.ToggleVote(fmt.Sprintf("fan-%d", v), idOf(r, "s2")); err != nil {
			t.Fatal(err)
		}
	}
	if got := titles(r); !eq(got, []string{"Song s1", "Song s2", "Song s4", "Song s3"}) {
		t.Fatalf("pin must hold slot 0: %v", got)
	}
	// Unpin -> back to vote order (s1 has the fewest votes).
	if err := r.UnpinItem(idOf(r, "s1")); err != nil {
		t.Fatal(err)
	}
	if got := titles(r); got[len(got)-1] != "Song s1" {
		t.Fatalf("after unpin: %v", got)
	}
	wantCode(t, r.MoveItem("nope", 0), CodeItemNotFound)
	wantCode(t, r.UnpinItem("nope"), CodeItemNotFound)
}

func TestPinMiddleSlotAndClamp(t *testing.T) {
	r, _ := votedRoom(t, 4) // s4 s3 s2 s1
	if err := r.MoveItem(idOf(r, "s4"), 2); err != nil {
		t.Fatal(err)
	}
	if got := titles(r); !eq(got, []string{"Song s3", "Song s2", "Song s4", "Song s1"}) {
		t.Fatalf("pin at 2: %v", got)
	}
	if err := r.MoveItem(idOf(r, "s3"), 99); err != nil { // clamped to the last slot
		t.Fatal(err)
	}
	if got := titles(r); got[3] != "Song s3" || got[2] != "Song s4" {
		t.Fatalf("clamp: %v", got)
	}
	if err := r.MoveItem(idOf(r, "s1"), -5); err != nil { // clamped to 0
		t.Fatal(err)
	}
	if got := titles(r); got[0] != "Song s1" {
		t.Fatalf("clamp to 0: %v", got)
	}
}

func TestPinCollisionPushesDown(t *testing.T) {
	r, _ := votedRoom(t, 5) // s5 s4 s3 s2 s1
	mustMove := func(name string, to int) {
		t.Helper()
		if err := r.MoveItem(idOf(r, name), to); err != nil {
			t.Fatal(err)
		}
	}
	mustMove("s1", 1)
	mustMove("s2", 2)
	mustMove("s3", 1) // takes slot 1: s1 -> 2, s2 -> 3
	if got := titles(r); !eq(got, []string{"Song s5", "Song s3", "Song s1", "Song s2", "Song s4"}) {
		t.Fatalf("collision: %v", got)
	}
	slots := map[string]int{}
	for _, it := range r.Queue {
		if it.Pinned {
			slots[it.Song.Title] = it.PinSlot
		}
	}
	if slots["Song s3"] != 1 || slots["Song s1"] != 2 || slots["Song s2"] != 3 {
		t.Fatalf("slots = %v", slots)
	}
}

func TestPinSlotsMoveUpWhenSongsPlay(t *testing.T) {
	r, _ := votedRoom(t, 4)                              // s4 s3 s2 s1
	if err := r.MoveItem(idOf(r, "s1"), 2); err != nil { // "3rd from now"
		t.Fatal(err)
	}
	r.Advance(false) // s4 plays
	if got := titles(r); !eq(got, []string{"Song s3", "Song s1", "Song s2"}) {
		t.Fatalf("after 1 play: %v", got)
	}
	r.Advance(false) // s3 plays
	if got := titles(r); got[0] != "Song s1" {
		t.Fatalf("pinned song should be next: %v", got)
	}
	r.Advance(false) // s1 plays: it leaves the queue unpinned
	if r.NowPlaying.Song.Title != "Song s1" || r.NowPlaying.Pinned {
		t.Fatalf("now playing = %+v", r.NowPlaying)
	}
}

func TestPinsSurviveRemoveAndBan(t *testing.T) {
	r, _ := votedRoom(t, 5) // s5 s4 s3 s2 s1
	if err := r.MoveItem(idOf(r, "s1"), 3); err != nil {
		t.Fatal(err)
	}
	if got := titles(r); got[3] != "Song s1" {
		t.Fatalf("precondition: %v", got)
	}
	if err := r.RemoveItem(idOf(r, "s5")); err != nil {
		t.Fatal(err)
	}
	r.SortQueue()
	if got := titles(r); got[3] != "Song s1" {
		t.Fatalf("after remove, pin should keep slot 3: %v", got)
	}
	r.Ban(PublicID("ABCD", "guest-g4"))
	if got := titles(r); got[2] != "Song s1" || len(got) != 3 {
		// only 3 songs left: the pinned song can't be 4th, so it's last
		t.Fatalf("after ban: %v", got)
	}
}

func TestPinAutoplayAndRealBelowAutoplay(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("real"), t0, ids)
	r.AddAutoplay([]Song{song("auto1"), song("auto2")}, t0, ids, 5)
	if err := r.MoveItem(idOf(r, "auto2"), 0); err != nil { // host's choice beats real requests
		t.Fatal(err)
	}
	if got := titles(r); !eq(got, []string{"Song auto2", "Song real", "Song auto1"}) {
		t.Fatalf("autoplay pin: %v", got)
	}
	if err := r.MoveItem(idOf(r, "real"), 2); err != nil { // real request pinned below autoplay
		t.Fatal(err)
	}
	if got := titles(r); !eq(got, []string{"Song auto2", "Song auto1", "Song real"}) {
		t.Fatalf("real below autoplay: %v", got)
	}
}

func TestByHostFlag(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, hostActor, song("h1"), t0, ids)
	mustAdd(t, r, guest("a"), song("g1"), t0, ids)
	r.AddAutoplay([]Song{song("auto")}, t0, ids, 5)
	mustAdd(t, r, hostActor, song("auto"), t0, ids) // host promotes an autoplay song
	mustAdd(t, r, guest("b"), song("h1"), t0, ids)  // a guest upvote doesn't change authorship
	by := map[string]bool{}
	for _, it := range r.Queue {
		by[it.Song.Title] = it.ByHost
	}
	if !by["Song h1"] || by["Song g1"] || !by["Song auto"] {
		t.Fatalf("ByHost = %v", by)
	}
}

func TestRadioSeedFallsBackToTopRequest(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	if r.RadioSeed() != "" {
		t.Fatal("empty room has no seed")
	}
	r.AddAutoplay([]Song{song("auto")}, t0, ids, 5)
	if r.RadioSeed() != "" {
		t.Fatal("autoplay items are not seeds")
	}
	mustAdd(t, r, guest("a"), song("req"), t0, ids)
	if r.RadioSeed() != song("req").VideoID {
		t.Fatalf("seed = %q", r.RadioSeed())
	}
	r.Advance(false)
	if r.RadioSeed() != song("req").VideoID { // now playing
		t.Fatalf("seed = %q", r.RadioSeed())
	}
}

func TestValidateSongKind(t *testing.T) {
	for _, k := range []string{"", KindSong, KindVideo} {
		s := song("x")
		s.Kind = k
		if err := ValidateSong(s); err != nil {
			t.Errorf("kind %q rejected: %v", k, err)
		}
	}
	s := song("x")
	s.Kind = "podcast"
	wantCode(t, ValidateSong(s), CodeInvalidSong)
}

// ---- Phase 9: moderators, videos toggle, clear queue, import ----

func videoSong(id string) Song { s := song(id); s.Kind = KindVideo; return s }

func TestModeratorExemptLikeHost(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	_ = r.SetSongLimit(1)
	r.Locked = true
	mod := Actor{GuestID: "guest-mod", Nickname: "mod", IsModerator: true}
	for i := 0; i < 3; i++ {
		mustAdd(t, r, mod, song(fmt.Sprintf("m%d", i)), t0, ids)
	}
	wantCode(t, r.AddSong(guest("g"), song("g1"), t0, ids), CodeQueueLocked)
	for _, it := range r.Queue {
		if it.ByHost {
			t.Fatal("moderator songs are not Host picks")
		}
	}
}

func TestSetModeratorAndBanDemotes(t *testing.T) {
	r := newRoom()
	r.HostPublicID = "hostpid"
	if err := r.SetModerator("p1", true); err != nil || !r.IsModerator("p1") {
		t.Fatalf("promote: %v", err)
	}
	_ = r.SetModerator("p1", true) // idempotent
	if len(r.Moderators) != 1 {
		t.Fatalf("moderators = %v", r.Moderators)
	}
	wantCode(t, r.SetModerator("hostpid", true), CodeInvalidLimit)
	wantCode(t, r.SetModerator("", true), CodeInvalidLimit)
	r.Ban("p1")
	if r.IsModerator("p1") {
		t.Fatal("ban must remove the moderator role")
	}
	_ = r.SetModerator("p2", true)
	_ = r.SetModerator("p2", false)
	if r.IsModerator("p2") {
		t.Fatal("revoke failed")
	}
}

func TestVideosToggle(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), videoSong("v1"), t0, ids) // allowed by default
	r.RejectVideos = true
	wantCode(t, r.AddSong(guest("b"), videoSong("v2"), t0, ids), CodeVideosDisabled)
	wantCode(t, r.AddSong(hostActor, videoSong("v3"), t0, ids), CodeVideosDisabled) // applies to the host too
	mustAdd(t, r, guest("b"), song("s1"), t0, ids)                                  // songs fine
	mustAdd(t, r, guest("c"), videoSong("v1"), t0, ids)                             // upvoting a queued video is fine
	if len(r.Queue) != 2 {
		t.Fatalf("queued videos must stay: %v", titles(r))
	}
	n := r.AddAutoplay([]Song{videoSong("rv"), song("rs")}, t0, ids, 5)
	if n != 1 || r.Queue[len(r.Queue)-1].Song.Kind == KindVideo {
		t.Fatalf("radio videos must be skipped: added %d", n)
	}
}

func TestClearQueueHoldsAutoplay(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("a1"), t0, ids)
	mustAdd(t, r, guest("a"), song("a2"), t0, ids)
	r.Advance(false)
	r.AddAutoplay([]Song{song("r1")}, t0, ids, 5)
	r.ClearQueue()
	if len(r.Queue) != 0 || !r.AutoplayHold || r.NowPlaying == nil {
		t.Fatalf("clear: queue=%v hold=%v now=%v", titles(r), r.AutoplayHold, r.NowPlaying)
	}
	mustAdd(t, r, guest("b"), song("b1"), t0, ids) // a request releases the hold
	if r.AutoplayHold {
		t.Fatal("request should release the hold")
	}
	r.ClearQueue()
	r.Advance(false) // and so does the next song
	if r.AutoplayHold {
		t.Fatal("next song should release the hold")
	}
}

func TestAddImported(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("dup"), t0, ids)
	bad := song("bad")
	bad.DurationSeconds = 9999
	songs := []Song{song("i1"), song("dup"), bad, videoSong("iv"), song("i2"), song("i3")}
	host := Actor{GuestID: "guest-host", Nickname: "Host", IsHost: true}
	r.RejectVideos = true
	added, skipped := r.AddImported(songs, host, t0, ids, 2)
	if added != 2 || skipped != 4 {
		t.Fatalf("added=%d skipped=%d", added, skipped)
	}
	var imported []string
	for _, it := range r.Queue {
		if it.ByHost {
			imported = append(imported, it.Song.Title)
			if len(it.Voters) != 0 || !it.Imported {
				t.Errorf("imported item: voters=%v imported=%v", it.Voters, it.Imported)
			}
		}
	}
	if !eq(imported, []string{"Song i1", "Song i2"}) {
		t.Fatalf("imported in order up to the cap: %v", imported)
	}
}

func TestValidateArtistID(t *testing.T) {
	s := song("a")
	s.ArtistID = "UCabc_DEF-123"
	if err := ValidateSong(s); err != nil {
		t.Fatalf("valid artistId rejected: %v", err)
	}
	s.ArtistID = "bad id/../x"
	wantCode(t, ValidateSong(s), CodeInvalidSong)
}

func TestPlayNow(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("now"), t0, ids)
	r.Advance(false) // "now" is playing
	mustAdd(t, r, guest("b"), song("b1"), t0, ids)
	r.AddAutoplay([]Song{song("r1"), song("r2")}, t0, ids, 5)
	if err := r.MoveItem(r.Queue[2].ID, 0); err != nil { // pin r2 to the top
		t.Fatal(err)
	}
	target := r.Queue[2].ID // r1, an autoplay song at the bottom
	prev, err := r.PlayNow(target)
	if err != nil || prev == nil || prev.Song.Title != "Song now" {
		t.Fatalf("prev=%v err=%v", prev, err)
	}
	if r.NowPlaying == nil || r.NowPlaying.ID != target {
		t.Fatalf("now playing = %+v", r.NowPlaying)
	}
	if got := titles(r); !eq(got, []string{"Song r2", "Song b1"}) {
		t.Fatalf("queue after play now = %v (pin kept first)", got)
	}
	if r.LastPlayedVideoID != song("now").VideoID {
		t.Fatal("the interrupted song counts as played")
	}
	_, err = r.PlayNow("missing")
	wantCode(t, err, CodeItemNotFound)
}

func TestRadioSeedsAndExclude(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	for _, id := range []string{"a", "b", "c"} {
		mustAdd(t, r, guest(id), song(id), t0, ids)
		r.Advance(false)
	}
	r.Advance(false) // nothing playing; history a, b, c
	mustAdd(t, r, guest("x"), song("req"), t0, ids)
	got := r.RadioSeeds(10)
	want := []string{song("c").VideoID, song("b").VideoID, song("a").VideoID, song("req").VideoID}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("seeds = %v, want %v", got, want)
	}
	ex := r.AutoplayExclude(t0)
	for _, v := range append(want, song("req").VideoID) {
		if !slices.Contains(ex, v) {
			t.Fatalf("exclude %v misses %s", ex, v)
		}
	}
}

func TestClearQueueHoldsAutoplayOnlyWhilePlaying(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("a"), t0, ids)
	r.ClearQueue()
	if r.AutoplayHold {
		t.Fatal("nothing playing: no hold (it would mean silence)")
	}
	mustAdd(t, r, guest("a"), song("b"), t0, ids)
	mustAdd(t, r, guest("c"), song("c"), t0, ids)
	r.Advance(false) // b playing
	r.ClearQueue()
	if !r.AutoplayHold || len(r.Queue) != 0 {
		t.Fatalf("playing: hold until the next song (hold=%v queue=%d)", r.AutoplayHold, len(r.Queue))
	}
}

func TestHistory(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("a1"), t0, ids)
	r.Advance(false) // a1 playing
	r.SetPosition(30_000, t0.Add(time.Minute), false)
	mustAdd(t, r, guest("b"), song("b1"), t0, ids)
	r.Advance(false) // a1 ended → Played; b1 playing
	if len(r.History) != 1 || r.History[0].Song.VideoID != song("a1").VideoID || r.History[0].AddedBy.GuestID != guest("a").GuestID {
		t.Fatalf("history = %+v", r.History)
	}
	if want := t0.Add(30 * time.Second); !r.History[0].PlayedAt.Equal(want) {
		t.Fatalf("played at %v, want %v (when it started)", r.History[0].PlayedAt, want)
	}
	r.Advance(true) // b1 failed: not in Played
	if len(r.History) != 1 {
		t.Fatalf("a failed song was recorded: %+v", r.History)
	}
	for i := range HistoryMax + 5 {
		mustAdd(t, r, guest("c"), song(fmt.Sprintf("c%d", i)), t0, ids)
		r.Advance(false)
	}
	r.Advance(false)
	if len(r.History) != HistoryMax || r.History[HistoryMax-1].Song.VideoID != song(fmt.Sprintf("c%d", HistoryMax+4)).VideoID {
		t.Fatalf("cap: len=%d last=%+v", len(r.History), r.History[len(r.History)-1].Song)
	}
	if c := r.Clone(); len(c.History) != HistoryMax || &c.History[0] == &r.History[0] {
		t.Fatal("clone must deep-copy the history")
	}
}

func TestPlaySongFromHistory(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	host := Actor{GuestID: "h", IsHost: true}
	mustAdd(t, r, guest("a"), song("a1"), t0, ids)
	r.Advance(false)
	mustAdd(t, r, guest("a"), song("a2"), t0, ids)
	r.Advance(false) // a1 played, a2 playing
	if s, ok := r.PlayedSong(song("a1").VideoID); !ok || s.Title != "Song a1" {
		t.Fatalf("PlayedSong = %+v %v", s, ok)
	}
	wantCode(t, r.PlaySong(host, song("zz").VideoID, t0, ids), CodeItemNotFound)
	if err := r.PlaySong(host, song("a1").VideoID, t0, ids); err != nil {
		t.Fatal(err)
	}
	if r.NowPlaying == nil || r.NowPlaying.Song.VideoID != song("a1").VideoID || !r.NowPlaying.ByHost {
		t.Fatalf("now playing = %+v", r.NowPlaying)
	}
	wantCode(t, r.PlaySong(host, song("a1").VideoID, t0, ids), CodeAlreadyPlaying)
	// Already waiting in the queue: that copy plays (no duplicate).
	mustAdd(t, r, guest("b"), song("a2"), t0, ids)
	if err := r.PlaySong(host, song("a2").VideoID, t0, ids); err != nil {
		t.Fatal(err)
	}
	if r.NowPlaying.Song.VideoID != song("a2").VideoID || len(r.Queue) != 0 {
		t.Fatalf("now=%+v queue=%v", r.NowPlaying.Song, titles(r))
	}
}

func TestAutoplayStyleAndDislike(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	r.AddAutoplay([]Song{song("a1"), song("a2"), song("a3")}, t0, ids, 5)
	if _, err := r.ToggleVote("g", r.Queue[0].ID); err != nil { // a1 has a vote: it stays
		t.Fatal(err)
	}
	if err := r.MoveItem(r.Queue[2].ID, 0); err != nil { // pin one: it stays
		t.Fatal(err)
	}
	mustAdd(t, r, guest("b"), song("req"), t0, ids)
	if r.Style() != StyleFamiliar {
		t.Fatalf("default style = %s", r.Style())
	}
	if _, err := r.SetAutoplayStyle("polka"); err == nil {
		t.Fatal("unknown style must fail")
	}
	dropped, err := r.SetAutoplayStyle(StyleParty)
	if err != nil || dropped != 1 || r.Style() != StyleParty || len(r.Queue) != 3 {
		t.Fatalf("dropped=%d err=%v style=%s queue=%v", dropped, err, r.Style(), titles(r))
	}
	if n, _ := r.SetAutoplayStyle(StyleParty); n != 0 {
		t.Fatal("same style: nothing changes")
	}
	if StyleNeedsAccount(StyleParty) || StyleNeedsAccount(StyleChill) || !StyleNeedsAccount(StyleDiscover) || !StyleNeedsAccount(StyleFamiliar) {
		t.Fatal("which styles need an account")
	}
	// Dislike: never suggested again; unvoted autoplay copies leave; a request stays.
	r.AddAutoplay([]Song{song("bad")}, t0, ids, 5)
	r.Dislike(song("bad").VideoID)
	r.Dislike(song("req").VideoID)
	if slices.Contains(titles(r), "Song bad") || !slices.Contains(titles(r), "Song req") {
		t.Fatalf("queue after dislikes = %v", titles(r))
	}
	if !slices.Contains(r.AutoplayExclude(t0), song("bad").VideoID) || r.AddAutoplay([]Song{song("bad")}, t0, ids, 5) != 0 {
		t.Fatal("a disliked song must never come back through autoplay")
	}
	r.Undislike(song("bad").VideoID)
	if slices.Contains(r.Disliked, song("bad").VideoID) {
		t.Fatal("undislike")
	}
	if c := r.Clone(); len(c.Disliked) != len(r.Disliked) || &c.Disliked[0] == &r.Disliked[0] {
		t.Fatal("clone must copy the dislikes")
	}
}
