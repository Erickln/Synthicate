package room

import (
	"slices"
	"testing"
	"time"
)

// present returns the public IDs of the given guests (by guest() name) in room r.
func present(r *Room, names ...string) []string {
	out := make([]string, len(names))
	for i, n := range names {
		out[i] = PublicID(r.RoomCode, guest(n).GuestID)
	}
	return out
}

func TestRemoveNeededThreshold(t *testing.T) {
	r := newRoom()
	it := &QueueItem{AddedBy: &Guest{GuestID: guest("adder").GuestID}}
	auto := &QueueItem{IsAutoplay: true}
	names := func(n int, withAdder bool) []string {
		var out []string
		for i := range n {
			out = append(out, string(rune('a'+i%26))+string(rune('a'+i/26)))
		}
		if withAdder {
			out = append(out, "adder")
		}
		return out
	}
	cases := []struct {
		others int
		want   int
	}{{0, 3}, {1, 3}, {2, 3}, {3, 3}, {4, 3}, {5, 4}, {6, 4}, {10, 7}, {49, 33}, {50, 33}}
	for _, c := range cases {
		// The adder never counts.
		if got := r.RemoveNeeded(it, present(r, names(c.others, true)...)); got != c.want {
			t.Errorf("%d others + adder: needed %d, want %d", c.others, got, c.want)
		}
		if got := r.RemoveNeeded(it, present(r, names(c.others, false)...)); got != c.want {
			t.Errorf("%d others, adder away: needed %d, want %d", c.others, got, c.want)
		}
		// Autoplay songs have no adder: everyone counts.
		if got := r.RemoveNeeded(auto, present(r, names(c.others, false)...)); got != c.want {
			t.Errorf("autoplay, %d people: needed %d, want %d", c.others, got, c.want)
		}
	}
}

func TestRemoveOwn(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("a1"), t0, ids)
	mustAdd(t, r, guest("a"), song("a2"), t0, ids)
	r.AddAutoplay([]Song{song("auto")}, t0, ids, 5)

	byTitle := func(title string) *QueueItem {
		i := slices.IndexFunc(r.Queue, func(it QueueItem) bool { return it.Song.Title == title })
		return &r.Queue[i]
	}
	a1, a2, auto := byTitle("Song a1").ID, byTitle("Song a2").ID, byTitle("Song auto").ID

	// Someone else can't remove it.
	wantCode(t, r.RemoveOwn(guest("b").GuestID, a1), CodeCannotRemove)
	// Nobody owns an autoplay song.
	wantCode(t, r.RemoveOwn(guest("a").GuestID, auto), CodeCannotRemove)
	// Another vote makes it the crowd's too.
	if _, err := r.ToggleVote(guest("b").GuestID, a2); err != nil {
		t.Fatal(err)
	}
	if CanRemoveOwn(guest("a").GuestID, byTitle("Song a2")) {
		t.Fatal("CanRemoveOwn true after another guest voted")
	}
	wantCode(t, r.RemoveOwn(guest("a").GuestID, a2), CodeCannotRemove)
	// Only the adder's own vote: allowed, and it frees the song-limit slot.
	r.SongLimit = 2
	if err := r.RemoveOwn(guest("a").GuestID, a1); err != nil {
		t.Fatal(err)
	}
	if r.PendingCount(guest("a").GuestID) != 1 {
		t.Fatalf("pending = %d, want 1", r.PendingCount(guest("a").GuestID))
	}
	mustAdd(t, r, guest("a"), song("a3"), t0, ids)
	// Also allowed after un-voting their own song.
	a3 := byTitle("Song a3").ID
	if _, err := r.ToggleVote(guest("a").GuestID, a3); err != nil {
		t.Fatal(err)
	}
	if err := r.RemoveOwn(guest("a").GuestID, a3); err != nil {
		t.Fatal(err)
	}
	wantCode(t, r.RemoveOwn(guest("a").GuestID, a3), CodeItemNotFound)
}

func TestVoteOffRemovesAndBlocks(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("x"), t0, ids)
	id := r.Queue[0].ID
	ppl := present(r, "a", "b", "c", "d", "e") // 4 others -> 3 needed

	for _, v := range []string{"b", "c"} {
		gone, err := r.ToggleRemoveVote(guest(v).GuestID, id, ppl, t0)
		if err != nil || gone != nil {
			t.Fatalf("vote %s: gone=%v err=%v", v, gone, err)
		}
	}
	if len(r.Queue) != 1 || len(r.Queue[0].RemoveVoters) != 2 {
		t.Fatalf("queue = %+v", r.Queue)
	}
	gone, err := r.ToggleRemoveVote(guest("d").GuestID, id, ppl, t0)
	if err != nil || gone == nil || gone.Song.VideoID != song("x").VideoID {
		t.Fatalf("third vote: gone=%v err=%v", gone, err)
	}
	if len(r.Queue) != 0 {
		t.Fatal("song still queued")
	}

	// Blocked for guests for 30 minutes; host and moderators can add it.
	wantCode(t, r.AddSong(guest("b"), song("x"), t0.Add(time.Minute), ids), CodeVotedOff)
	if r.AddAutoplay([]Song{song("x")}, t0.Add(time.Minute), ids, 5) != 0 {
		t.Fatal("autoplay added a voted-off song")
	}
	if !slices.Contains(r.AutoplayExclude(t0.Add(time.Minute)), song("x").VideoID) {
		t.Fatal("AutoplayExclude misses the voted-off song")
	}
	mod := guest("m")
	mod.IsModerator = true
	mustAdd(t, r, mod, song("x"), t0.Add(time.Minute), ids)
	r.Queue = []QueueItem{}
	// After the block, guests can add it again.
	later := t0.Add(VoteOffBlock + time.Second)
	if slices.Contains(r.AutoplayExclude(later), song("x").VideoID) {
		t.Fatal("block didn't expire")
	}
	mustAdd(t, r, guest("b"), song("x"), later, ids)
}

func TestVoteOffExclusiveWithUpvote(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("x"), t0, ids)
	id := r.Queue[0].ID
	ppl := present(r, "a", "b", "c", "d", "e", "f", "g")
	b := guest("b").GuestID

	if _, err := r.ToggleVote(b, id); err != nil {
		t.Fatal(err)
	}
	if _, err := r.ToggleRemoveVote(b, id, ppl, t0); err != nil {
		t.Fatal(err)
	}
	it := r.Queue[0]
	if slices.Contains(it.Voters, b) || !slices.Contains(it.RemoveVoters, b) {
		t.Fatalf("remove vote didn't replace the upvote: %+v", it)
	}
	if _, err := r.ToggleVote(b, id); err != nil {
		t.Fatal(err)
	}
	it = r.Queue[0]
	if !slices.Contains(it.Voters, b) || slices.Contains(it.RemoveVoters, b) {
		t.Fatalf("upvote didn't replace the remove vote: %+v", it)
	}
	// Adding a queued song is an upvote: it also takes back the remove vote.
	if _, err := r.ToggleVote(b, id); err != nil { // un-vote
		t.Fatal(err)
	}
	if _, err := r.ToggleRemoveVote(b, id, ppl, t0); err != nil {
		t.Fatal(err)
	}
	mustAdd(t, r, guest("b"), song("x"), t0, ids)
	if slices.Contains(r.Queue[0].RemoveVoters, b) {
		t.Fatal("add-as-upvote kept the remove vote")
	}
	// Toggling twice takes the remove vote back.
	c := guest("c").GuestID
	r.ToggleRemoveVote(c, id, ppl, t0)
	r.ToggleRemoveVote(c, id, ppl, t0)
	if len(r.Queue[0].RemoveVoters) != 0 {
		t.Fatal("second toggle didn't take the remove vote back")
	}
}

func TestVoteOffNotAllowed(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("mine"), t0, ids)
	mustAdd(t, r, hostActor, song("pick"), t0, ids)
	mustAdd(t, r, guest("a"), song("pin"), t0, ids)
	find := func(title string) string {
		return r.Queue[slices.IndexFunc(r.Queue, func(it QueueItem) bool { return it.Song.Title == title })].ID
	}
	if err := r.MoveItem(find("Song pin"), 0); err != nil {
		t.Fatal(err)
	}
	ppl := present(r, "a", "b")
	_, err := r.ToggleRemoveVote(guest("a").GuestID, find("Song mine"), ppl, t0)
	wantCode(t, err, CodeCannotRemove) // the adder
	_, err = r.ToggleRemoveVote(guest("b").GuestID, find("Song pick"), ppl, t0)
	wantCode(t, err, CodeCannotRemove) // host pick
	_, err = r.ToggleRemoveVote(guest("b").GuestID, find("Song pin"), ppl, t0)
	wantCode(t, err, CodeCannotRemove) // pinned
	_, err = r.ToggleRemoveVote(guest("b").GuestID, "nope", ppl, t0)
	wantCode(t, err, CodeItemNotFound)
}

func TestApplyVoteOffsWhenPeopleLeave(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("x"), t0, ids)
	mustAdd(t, r, guest("a"), song("y"), t0, ids)
	x := r.Queue[slices.IndexFunc(r.Queue, func(it QueueItem) bool { return it.Song.Title == "Song x" })].ID
	many := present(r, "a", "b", "c", "d", "e", "f", "g") // 6 others -> 4 needed
	for _, v := range []string{"b", "c", "d"} {
		if gone, _ := r.ToggleRemoveVote(guest(v).GuestID, x, many, t0); gone != nil {
			t.Fatal("removed too early")
		}
	}
	if gone := r.ApplyVoteOffs(many, t0); len(gone) != 0 {
		t.Fatal("ApplyVoteOffs removed with the same people")
	}
	fewer := present(r, "a", "b", "c", "d", "e") // 4 others -> 3 needed
	gone := r.ApplyVoteOffs(fewer, t0)
	if len(gone) != 1 || gone[0].Song.Title != "Song x" || len(r.Queue) != 1 || r.Queue[0].Song.Title != "Song y" {
		t.Fatalf("gone = %v, queue = %v", gone, titles(r))
	}
	if !r.IsVotedOff(song("x").VideoID, t0) {
		t.Fatal("not blocked after ApplyVoteOffs")
	}
}

func TestBanDropsRemoveVotes(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("x"), t0, ids)
	ppl := present(r, "a", "b", "c", "d", "e", "f", "g")
	r.ToggleRemoveVote(guest("b").GuestID, r.Queue[0].ID, ppl, t0)
	r.Ban(PublicID(r.RoomCode, guest("b").GuestID))
	if len(r.Queue[0].RemoveVoters) != 0 {
		t.Fatal("ban kept the remove vote")
	}
}

func TestCloneCopiesVoteOff(t *testing.T) {
	r := newRoom()
	ids := seqIDs()
	mustAdd(t, r, guest("a"), song("x"), t0, ids)
	mustAdd(t, r, guest("a"), song("y"), t0, ids)
	ppl := present(r, "a", "b", "c", "d")
	r.ToggleRemoveVote(guest("b").GuestID, r.Queue[1].ID, ppl, t0)
	r.VotedOff = map[string]time.Time{"zzzzzzzzzzz": t0}
	c := r.Clone()
	c.Queue[1].RemoveVoters[0] = "changed"
	c.VotedOff["other"] = t0
	if r.Queue[1].RemoveVoters[0] == "changed" || len(r.VotedOff) != 1 {
		t.Fatal("Clone shares vote-off state")
	}
}
