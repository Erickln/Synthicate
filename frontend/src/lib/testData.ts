import type { QueueItem } from '../types/ws'

export function item(id: string, extra: Partial<QueueItem> = {}): QueueItem {
  return {
    id,
    song: { videoId: `${id}`.padEnd(11, '_').slice(0, 11), title: `Song ${id}`, artist: 'A', thumbnail: '', durationSeconds: 200 },
    addedBy: { publicId: 'p1', nickname: 'ann' },
    votes: 1,
    votedByMe: false,
    addedByMe: false,
    isAutoplay: false,
    addedAt: '2026-01-01T00:00:00Z',
    byHost: false,
    pinned: false,
    imported: false,
    removeVotes: 0,
    removeNeeded: 3,
    removeVotedByMe: false,
    canRemove: false,
    canVoteOff: true,
    ...extra,
  }
}
