// Crossfade between songs (pure, unit-tested). Per device, Off by default.
//
// The host's player asks for the next song `fade` seconds before the current one ends, so the
// party's timeline changes early and the old song still has `fade` seconds to fade out. A guest's
// fade can only overlap as long as the old song keeps going (the host decides when songs change).

export const CROSSFADE_MIN = 1
export const CROSSFADE_MAX = 12
/** A skip / Play now / removal fades this fast when crossfade is on. */
export const SKIP_FADE_S = 1
/** If the new song hasn't started after this long, the old one just stops (clean cut). */
export const START_TIMEOUT_MS = 4000

export const clampCrossfade = (s: number): number => (Number.isFinite(s) && s > 0 ? Math.round(Math.min(CROSSFADE_MAX, Math.max(CROSSFADE_MIN, s))) : 0)

/** The saved setting: seconds, 0 = Off (the default). */
export function parseCrossfade(raw: string | null): number {
  if (raw === null || raw.trim() === '') return 0
  return clampCrossfade(Number(raw))
}

/** Equal-power gains at `progress` (0 → 1): the old song fades out while the new one fades in. */
export function fadeGains(progress: number): { out: number; in: number } {
  const p = Math.min(1, Math.max(0, progress))
  return { out: Math.cos((p * Math.PI) / 2), in: Math.sin((p * Math.PI) / 2) }
}

/** The fade for a song of this length: never more than half the song. */
export function fadeFor(settingS: number, durationS: number): number {
  if (settingS <= 0) return 0
  if (!(durationS > 0)) return settingS
  return Math.max(0, Math.min(settingS, durationS / 2))
}

/** Host: time to ask for the next song (the fade starts) while this one plays. */
export function shouldStartNext(settingS: number, durationS: number, currentS: number): boolean {
  const fade = fadeFor(settingS, durationS)
  return fade > 0 && durationS > 0 && currentS > 0 && durationS - currentS <= fade
}

/**
 * How long the change to a new song fades, in seconds (0 = cut). `oldRemainingS` is what's left
 * of the song that is still playing; `natural` means it was nearly over (it ended "on time").
 */
export function transitionFade(settingS: number, oldRemainingS: number, natural: boolean): number {
  if (settingS <= 0 || !(oldRemainingS > 0.25)) return 0
  if (natural) return Math.min(settingS, oldRemainingS)
  return Math.min(SKIP_FADE_S, oldRemainingS)
}

/** Guest: did the old song end on time (a natural change), rather than being skipped? */
export const endedOnTime = (oldRemainingS: number, settingS: number): boolean => oldRemainingS <= Math.max(settingS, SKIP_FADE_S) + 2
