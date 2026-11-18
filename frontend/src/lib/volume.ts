// Volume − / + buttons (pure, unit-tested).
import type { VolumeState } from './prefs'

/** Step for the volume − / + buttons. */
export const VOLUME_STEP = 5

/** Next level for a − / + press: unmutes, clamps to 0–100, snaps to the step grid. */
export function stepVolume(v: VolumeState, dir: 1 | -1): VolumeState {
  const base = v.muted ? 0 : v.level
  const snapped = dir > 0 ? Math.floor(base / VOLUME_STEP) * VOLUME_STEP + VOLUME_STEP : Math.ceil(base / VOLUME_STEP) * VOLUME_STEP - VOLUME_STEP
  return { level: Math.max(0, Math.min(100, snapped)), muted: false }
}

/** Volume change per mouse-wheel notch (finer than the − / + buttons). */
export const WHEEL_STEP = 2
const NOTCH_PX = 100

/** Wheel deltas in pixels (lines and pages converted like browsers do). */
export const wheelPixels = (deltaY: number, deltaMode: number): number => deltaY * (deltaMode === 1 ? 40 : deltaMode === 2 ? 800 : 1)

/**
 * Next volume for a wheel event over the volume control: up raises it, down lowers it,
 * WHEEL_STEP per notch. A mouse notch (a big delta) always counts as at least one step; small
 * trackpad deltas add up in `carry` until they make a whole notch.
 */
export function wheelVolume(v: VolumeState, deltaPx: number, carry: number): { volume: VolumeState; carry: number } {
  let steps: number
  if (Math.abs(deltaPx) >= NOTCH_PX / 2) {
    steps = Math.sign(deltaPx) * Math.max(1, Math.round(Math.abs(deltaPx) / NOTCH_PX))
    carry = 0
  } else {
    carry += deltaPx
    steps = Math.trunc(carry / NOTCH_PX)
    carry -= steps * NOTCH_PX
  }
  if (steps === 0) return { volume: v, carry }
  const base = v.muted ? 0 : v.level
  if (v.muted && steps > 0) return { volume: v, carry } // wheel down on a muted player: nothing to lower
  const level = Math.max(0, Math.min(100, base - steps * WHEEL_STEP)) // deltaY < 0 is "wheel up"
  return { volume: { level, muted: false }, carry }
}
