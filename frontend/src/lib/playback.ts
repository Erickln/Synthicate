// Pure decisions for the Host player loop (see CLAUDE.md "Phase 0 findings").
// The component (HostPlayer) only executes what these functions decide.
import type { QueueItem } from '../types/ws'

/** YouTube iFrame API player states. */
export const PlayerState = {
  Unstarted: -1,
  Ended: 0,
  Playing: 1,
  Paused: 2,
  Buffering: 3,
  Cued: 5,
} as const

export interface Loaded {
  id: string
  mode: 'cued' | 'loaded'
}

export type LoadAction =
  | { kind: 'load'; videoId: string; itemId: string } // load and play
  | { kind: 'cue'; videoId: string; itemId: string } // show thumbnail, don't play
  | { kind: 'play' } // already cued: just play
  | { kind: 'stop' }
  | { kind: 'none' }

/** What to do with the player when now_playing (or the started flag) changes. */
export function decideLoad(item: QueueItem | null, loaded: Loaded | null, started: boolean): LoadAction {
  if (!item) return loaded ? { kind: 'stop' } : { kind: 'none' }
  if (!loaded || loaded.id !== item.id) {
    return started
      ? { kind: 'load', videoId: item.song.videoId, itemId: item.id }
      : { kind: 'cue', videoId: item.song.videoId, itemId: item.id }
  }
  if (started && loaded.mode === 'cued') return { kind: 'play' }
  return { kind: 'none' }
}

/** A stable key for "the queue as far as kick-off is concerned". */
export const queueKey = (queue: QueueItem[]): string => (queue.length ? `${queue[0].id}:${queue.length}` : '')

/**
 * Start playback when the party is running, nothing plays, and songs are waiting.
 * Sent at most once per queue state (the server also ignores stale pops).
 */
export function shouldKickOff(started: boolean, nowPlaying: QueueItem | null, queue: QueueItem[], lastKickKey: string | null): boolean {
  return started && nowPlaying === null && queue.length > 0 && lastKickKey !== queueKey(queue)
}

export type StateReaction = 'pop_next' | 'report_pause' | 'report_resume' | 'none'

/**
 * How to react to a player state change.
 * - ENDED: ask the server for the next song.
 * - PAUSED we didn't request (a click inside the iframe): tell the server, so guests see it.
 * - PLAYING while the server thinks we're paused (resumed inside the iframe): tell the server.
 */
export function reactToState(state: number, ctx: { started: boolean; pauseRequested: boolean; serverPaused: boolean }): StateReaction {
  if (!ctx.started) return 'none'
  switch (state) {
    case PlayerState.Ended:
      return 'pop_next'
    case PlayerState.Paused:
      return !ctx.pauseRequested && !ctx.serverPaused ? 'report_pause' : 'none'
    case PlayerState.Playing:
      return ctx.serverPaused ? 'report_resume' : 'none'
    default:
      return 'none'
  }
}

/**
 * After a refresh mid-song we try to resume without a click. It only counts if it is really
 * playing with sound: never fall back to muted playback silently.
 */
export const resumeSucceeded = (lastState: number | null, muted: boolean): boolean =>
  lastState === PlayerState.Playing && !muted

export const RESUME_CHECK_MS = 3000
