// Pure helpers for the Guest view.
import type { QueueItem, Song } from '../types/ws'

export const MAX_PENDING = 3

export type SongStatus =
  | { kind: 'add' } // not in the queue
  | { kind: 'autoplay'; item: QueueItem } // queued as autoplay: adding promotes it (cap/lock apply)
  | { kind: 'queued'; item: QueueItem } // a real request: tapping votes (no cap/lock)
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

/** Why this guest can't add a new song right now (votes are never blocked). */
export function addBlockReason(locked: boolean, pending: number): BlockReason {
  if (locked) return 'locked'
  if (pending >= MAX_PENDING) return 'cap'
  return null
}

export const MIN_QUERY = 2
export const normalizeQuery = (q: string): string => q.trim().replace(/\s+/g, ' ')
