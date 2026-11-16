// The secret switch: clicking the logo UNLOCK_CLICKS times within UNLOCK_WINDOW_MS toggles the
// animations on this device. Pure, so it's unit-tested.

export const UNLOCK_CLICKS = 10
export const UNLOCK_WINDOW_MS = 4000

/** Records a click; returns the clicks still inside the window and whether this one completes the combo. */
export function registerClick(times: number[], now: number, clicks = UNLOCK_CLICKS, windowMs = UNLOCK_WINDOW_MS): { times: number[]; triggered: boolean } {
  const recent = [...times.filter((t) => now - t <= windowMs), now]
  if (recent.length >= clicks) return { times: [], triggered: true }
  return { times: recent, triggered: false }
}
