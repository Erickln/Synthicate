// Which animations a queue change should trigger. Every screen receives the same queue_updated
// snapshots, so everyone sees everyone's votes, adds and removals.
import type { QueueItem } from '../types/ws'

export interface Ghost {
  title: string
  thumbnail: string
}

export type FxEvent = { type: 'vote'; id: string } | { type: 'add'; id: string } | { type: 'remove'; id: string; ghost: Ghost }

/** At most this many animations per update (a cleared queue or a big import stays pleasant). */
export const MAX_EVENTS = 12

/**
 * prev → next:
 *   - more votes than before        → vote
 *   - a new song someone requested  → add (autoplay refills are quiet)
 *   - a song gone from the queue    → remove (the caller skips the one that just started playing)
 */
export function diffQueue(prev: QueueItem[], next: QueueItem[]): FxEvent[] {
  const before = new Map(prev.map((i) => [i.id, i]))
  const after = new Set(next.map((i) => i.id))
  const events: FxEvent[] = []
  for (const item of next) {
    const old = before.get(item.id)
    if (!old) {
      if (!item.isAutoplay) events.push({ type: 'add', id: item.id })
    } else if (item.votes > old.votes) {
      events.push({ type: 'vote', id: item.id })
    }
  }
  for (const item of prev) {
    if (!after.has(item.id)) events.push({ type: 'remove', id: item.id, ghost: { title: item.song.title, thumbnail: item.song.thumbnail } })
  }
  return events.slice(0, MAX_EVENTS)
}
