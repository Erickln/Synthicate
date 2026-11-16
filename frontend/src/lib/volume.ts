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
