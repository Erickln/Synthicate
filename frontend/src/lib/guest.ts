// Pure helpers for the Guest view.
import type { QueueItem, Song } from '../types/ws'

export type SongStatus =
  | { kind: 'add' } // not in the queue
  | { kind: 'autoplay'; item: QueueItem } // queued as autoplay: adding promotes it (limit/lock apply)
  | { kind: 'queued'; item: QueueItem } // a real request: tapping votes (no limit/lock)
  | { kind: 'playing' }

/** Where a search result stands relative to the live queue. */
export function songStatus(song: Song, queue: QueueItem[], nowPlaying: QueueItem | null): SongStatus {
  if (nowPlaying?.song.videoId === song.videoId) return { kind: 'playing' }
  const item = queue.find((i) => i.song.videoId === song.videoId)
  if (!item) return { kind: 'add' }
  return item.isAutoplay ? { kind: 'autoplay', item } : { kind: 'queued', item }
}

/** Real (non-autoplay) songs this guest added that are still waiting. */
export const myPendingCount = (queue: QueueItem[]): number => queue.filter((i) => i.addedByMe && !i.isAutoplay).length

export type BlockReason = 'locked' | 'cap' | null

/** Why this guest can't add a new song right now (votes are never blocked). limit 0 = unlimited. */
export function addBlockReason(locked: boolean, pending: number, limit: number): BlockReason {
  if (locked) return 'locked'
  if (limit > 0 && pending >= limit) return 'cap'
  return null
}

export const MIN_QUERY = 2
export const normalizeQuery = (q: string): string => q.trim().replace(/\s+/g, ' ')

/** What a role may do from the guest page: the co-host gets host powers (minus the player and QR). */
export type Powers = 'host' | 'moderator' | 'none'
export const powersOf = (role: string | null): Powers =>
  role === 'host' || role === 'cohost' ? 'host' : role === 'moderator' ? 'moderator' : 'none'

/** Public IDs this viewer may not ban: moderators can't ban any staff; the (co-)host can ban moderators. */
export function protectedIds(roster: { publicId: string; role: string }[], powers: Powers): Set<string> {
  const staff = powers === 'host' ? ['host', 'cohost'] : ['host', 'cohost', 'moderator']
  return new Set(roster.filter((u) => staff.includes(u.role)).map((u) => u.publicId))
}
