// Chaos Mode levels (pure, unit-tested). A secret, per-device mode: interactive elements wiggle and
// burst confetti on click, hover and typing. Unlocked by toggling the lyrics 10 times in a row.

export interface ChaosLevel {
  /** Wiggle: peak rotation (deg), peak scale and how long one wiggle lasts. */
  wiggleDeg: number
  wiggleScale: number
  wiggleMs: number
  /** Confetti pieces per click / per hover / per keystroke burst (0 = none). */
  clickConfetti: number
  hoverConfetti: number
  typeConfetti: number
  /** Minimum ms between hover / typing reactions (throttle). */
  hoverEveryMs: number
  typeEveryMs: number
  /** Whole-page shake on click (px, 0 = none). */
  shakePx: number
}

/** Subtle → Very, Very Annoying. */
export const CHAOS_LEVELS: readonly ChaosLevel[] = [
  { wiggleDeg: 2, wiggleScale: 1.02, wiggleMs: 320, clickConfetti: 10, hoverConfetti: 0, typeConfetti: 0, hoverEveryMs: 400, typeEveryMs: 400, shakePx: 0 },
  { wiggleDeg: 4, wiggleScale: 1.04, wiggleMs: 380, clickConfetti: 22, hoverConfetti: 4, typeConfetti: 3, hoverEveryMs: 250, typeEveryMs: 250, shakePx: 0 },
  { wiggleDeg: 7, wiggleScale: 1.07, wiggleMs: 450, clickConfetti: 40, hoverConfetti: 8, typeConfetti: 6, hoverEveryMs: 150, typeEveryMs: 150, shakePx: 0 },
  { wiggleDeg: 11, wiggleScale: 1.1, wiggleMs: 520, clickConfetti: 70, hoverConfetti: 14, typeConfetti: 10, hoverEveryMs: 90, typeEveryMs: 90, shakePx: 4 },
  { wiggleDeg: 18, wiggleScale: 1.16, wiggleMs: 600, clickConfetti: 120, hoverConfetti: 24, typeConfetti: 16, hoverEveryMs: 40, typeEveryMs: 40, shakePx: 10 },
]

export const MAX_LEVEL = CHAOS_LEVELS.length - 1

export const clampLevel = (n: number): number => (Number.isFinite(n) ? Math.min(MAX_LEVEL, Math.max(0, Math.round(n))) : 0)

/** The level to play: people who asked their system for reduced motion get Subtle at most. */
export function chaosLevel(level: number, reducedMotion: boolean): ChaosLevel {
  return CHAOS_LEVELS[reducedMotion ? 0 : clampLevel(level)]
}

/** Keyframes of one wiggle: a few shrinking swings around the element's center. */
export function wiggleFrames(l: ChaosLevel): Keyframe[] {
  const d = l.wiggleDeg
  return [
    { transform: 'rotate(0deg) scale(1)' },
    { transform: `rotate(${-d}deg) scale(${l.wiggleScale})` },
    { transform: `rotate(${d * 0.8}deg) scale(${l.wiggleScale})` },
    { transform: `rotate(${-d * 0.5}deg) scale(1)` },
    { transform: `rotate(${d * 0.25}deg) scale(1)` },
    { transform: 'rotate(0deg) scale(1)' },
  ]
}

/** Elements that react: anything you can click or type in. */
export const INTERACTIVE = 'button, a[href], input, select, textarea, label, summary, [role="button"], [role="switch"], [role="slider"]'

/** Returns true when enough time passed since `last` (and records now). */
export function throttle(last: { at: number }, now: number, everyMs: number): boolean {
  if (now - last.at < everyMs) return false
  last.at = now
  return true
}
