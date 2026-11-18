// Pure decisions for the Host player loop (see CLAUDE.md "Phase 0 findings").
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

/** A stable key for "the queue as far as kick-off is concerned". */
export const queueKey = (queue: QueueItem[]): string => (queue.length ? `${queue[0].id}:${queue.length}` : '')

/**
 * Start playback when the party is running, nothing plays, and songs are waiting.
 * Sent at most once per queue state (the server also ignores stale pops).
 */
export function shouldKickOff(started: boolean, nowPlaying: QueueItem | null, queue: QueueItem[], lastKickKey: string | null): boolean {
  return started && nowPlaying === null && queue.length > 0 && lastKickKey !== queueKey(queue)
}

export type StateReaction = 'pop_next' | 'report_playing' | 'report_paused' | 'none'

/**
 * How the Host reacts to its player's state: ENDED asks for the next song; PLAYING and PAUSED
 * (from the controls, a click inside the iframe, or a refresh) are reported with the position,
 * which is the shared timeline guests' players follow. `starting`: a new song was just loaded and
 * hasn't reported PLAYING yet.
 */
export function reactToState(state: number, starting = false): StateReaction {
  // Replacing a playing video makes YouTube report PAUSED for the outgoing one: that is not the
  // host pausing the new song (it used to pause the whole party right after a skip).
  if (starting && state === PlayerState.Paused) return 'none'
  switch (state) {
    case PlayerState.Ended:
      return 'pop_next'
    case PlayerState.Playing:
      return 'report_playing'
    case PlayerState.Paused:
      return 'report_paused'
    default:
      return 'none'
  }
}
