package room

import (
	"slices"
	"time"
)

// Guests removing their own songs, and the crowd voting a song off (Phase 20). Pure rules, like
// rules.go: the hub's room actor is the only caller.

const (
	// VoteOffPercent of the people present (not counting the song's adder) must vote to remove a song.
	VoteOffPercent = 66
	// VoteOffMin: a song never goes with fewer remove votes than this, however small the party.
	VoteOffMin = 3
	// VoteOffBlock: how long guests can't add a voted-off song again (autoplay skips it too).
	VoteOffBlock = 30 * time.Minute
)

const (
	CodeCannotRemove = "cannot_remove"
	CodeVotedOff     = "voted_off"
)

// RemoveNeeded is how many remove votes the song needs: VoteOffPercent of the people present
// (public IDs, one per person), not counting its adder, rounded up, and at least VoteOffMin.
func (r *Room) RemoveNeeded(it *QueueItem, present []string) int {
	adder := ""
	if it.AddedBy != nil {
		adder = PublicID(r.RoomCode, it.AddedBy.GuestID)
	}
	n := 0
	for _, p := range present {
		if p != adder {
			n++
		}
	}
	return max(VoteOffMin, (n*VoteOffPercent+99)/100)
}

// CanRemoveOwn: guestID added this request and nobody else has voted for it (their own vote
// doesn't count).
func CanRemoveOwn(guestID string, it *QueueItem) bool {
	if it.IsAutoplay || it.AddedBy == nil || it.AddedBy.GuestID != guestID {
		return false
	}
	for _, v := range it.Voters {
		if v != guestID {
			return false
		}
	}
	return true
}

// RemoveOwn deletes a guest's own song while nobody else has voted for it.
func (r *Room) RemoveOwn(guestID, itemID string) error {
	i := r.indexByID(itemID)
	if i < 0 {
		return ruleErr(CodeItemNotFound, "that song is no longer in the queue")
	}
	if !CanRemoveOwn(guestID, &r.Queue[i]) {
		return ruleErr(CodeCannotRemove, "you can only remove your own songs nobody else has voted for")
	}
	r.Queue = slices.Delete(r.Queue, i, i+1)
	return nil
}

// CanVoteOff: the song can be voted off (not a host pick, not pinned) and guestID didn't add it.
func CanVoteOff(guestID string, it *QueueItem) bool {
	if it.ByHost || it.Pinned {
		return false
	}
	return it.AddedBy == nil || it.AddedBy.GuestID != guestID
}

// ToggleRemoveVote turns guestID's remove vote on itemID on or off. Turning it on takes back that
// guest's upvote. If the song then has enough remove votes it leaves the queue and is returned.
func (r *Room) ToggleRemoveVote(guestID, itemID string, present []string, now time.Time) (*QueueItem, error) {
	i := r.indexByID(itemID)
	if i < 0 {
		return nil, ruleErr(CodeItemNotFound, "that song is no longer in the queue")
	}
	it := &r.Queue[i]
	if !CanVoteOff(guestID, it) {
		return nil, ruleErr(CodeCannotRemove, "that song can't be voted off")
	}
	if j := slices.Index(it.RemoveVoters, guestID); j >= 0 {
		it.RemoveVoters = slices.Delete(it.RemoveVoters, j, j+1)
		return nil, nil
	}
	it.RemoveVoters = append(it.RemoveVoters, guestID)
	it.Voters = slices.DeleteFunc(it.Voters, func(v string) bool { return v == guestID })
	if len(it.RemoveVoters) >= r.RemoveNeeded(it, present) {
		gone := r.voteOff(i, now)
		return &gone, nil
	}
	r.SortQueue()
	return nil, nil
}

// ApplyVoteOffs removes every song that has enough remove votes for the people present now (the
// number needed drops when someone leaves). It returns the songs that went.
func (r *Room) ApplyVoteOffs(present []string, now time.Time) []QueueItem {
	var gone []QueueItem
	for i := 0; i < len(r.Queue); {
		it := &r.Queue[i]
		if len(it.RemoveVoters) > 0 && CanVoteOff("", it) && len(it.RemoveVoters) >= r.RemoveNeeded(it, present) {
			gone = append(gone, r.voteOff(i, now))
			continue
		}
		i++
	}
	return gone
}

// HasRemoveVotes reports whether any queued song has remove votes (so its "n/needed" depends on
// who is present).
func (r *Room) HasRemoveVotes() bool {
	return slices.ContainsFunc(r.Queue, func(it QueueItem) bool { return len(it.RemoveVoters) > 0 })
}

// IsVotedOff reports whether guests are still blocked from adding videoID.
func (r *Room) IsVotedOff(videoID string, now time.Time) bool {
	until, ok := r.VotedOff[videoID]
	return ok && now.Before(until)
}

func (r *Room) voteOff(i int, now time.Time) QueueItem {
	gone := r.Queue[i]
	r.Queue = slices.Delete(r.Queue, i, i+1)
	for id, until := range r.VotedOff {
		if !now.Before(until) {
			delete(r.VotedOff, id)
		}
	}
	if r.VotedOff == nil {
		r.VotedOff = map[string]time.Time{}
	}
	r.VotedOff[gone.Song.VideoID] = now.Add(VoteOffBlock)
	return gone
}

// votedOffIDs lists the songs still blocked at `now`.
func (r *Room) votedOffIDs(now time.Time) []string {
	var out []string
	for id, until := range r.VotedOff {
		if now.Before(until) {
			out = append(out, id)
		}
	}
	return out
}
