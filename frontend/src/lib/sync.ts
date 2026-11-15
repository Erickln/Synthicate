// Pure listen-along math: where a player should be on the shared timeline, and what to do about drift.
// The server sends `positionMs` with every now_playing; we anchor it to our own clock at receipt,
// so no clock synchronization is needed (network latency is a few tens of ms).

export interface Timeline {
  positionMs: number
  receivedAt: number // local Date.now() when the now_playing arrived
  paused: boolean
}

export const DRIFT_TOLERANCE_MS = 1500
export const SYNC_INTERVAL_MS = 2000

/** Expected playback position right now. */
export function expectedPositionMs(tl: Timeline, now: number = Date.now()): number {
  if (tl.paused) return tl.positionMs
  return Math.max(0, tl.positionMs + (now - tl.receivedAt))
}

/** Seek when the player is more than the tolerance away from the timeline. */
export function needsSeek(expectedMs: number, actualMs: number, toleranceMs = DRIFT_TOLERANCE_MS): boolean {
  return Math.abs(expectedMs - actualMs) > toleranceMs
}

/**
 * Ad heuristic: the player says PLAYING but its position isn't advancing while the shared timeline
 * is (YouTube runs the ad inside the cross-origin iframe; the content position stays put).
 */
export function looksLikeAd(prevActualMs: number, actualMs: number, elapsedMs: number, playing: boolean): boolean {
  return playing && elapsedMs >= 1500 && actualMs - prevActualMs < 300
}

export type ListenStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'blocked' | 'ad' | 'error'
