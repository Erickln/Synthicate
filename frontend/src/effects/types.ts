// The animation-set contract. A new set = one file implementing EffectSet + one line in registry.ts.
import type { Ghost } from './diff'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** A canvas particle. Coordinates are CSS pixels in the viewport. */
export interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  /** Frames left / total frames. */
  life: number
  maxLife: number
  size: number
  /** HSL hue (0–360), saturation and lightness (%). */
  hue: number
  sat?: number
  light?: number
  gravity?: number
  /** Velocity multiplier per frame (air drag), e.g. 0.98. */
  drag?: number
  shape: 'spark' | 'dot' | 'star' | 'flame' | 'smoke' | 'ring'
  /** Draw a short trail behind sparks. */
  trail?: boolean
  /** Random brightness flicker (sparkles, embers). */
  flicker?: boolean
  /** Rings: radius grows by this per frame. */
  grow?: number
}

/** What an animation set can do: spawn particles, schedule bursts, show a DOM ghost of a row. */
export interface FxApi {
  spawn(p: Particle): void
  later(ms: number, fn: () => void): void
  /** A copy of a removed row (art + title) placed at rect, animated with a CSS class. */
  ghost(rect: Rect, ghost: Ghost, className: string, durationMs: number): void
  /** Intensity multiplier (0.5 / 1 / 1.5): scale particle counts with it. */
  scale: number
}

export interface EffectSet {
  id: string
  name: string
  vote(fx: FxApi, rect: Rect): void
  add(fx: FxApi, rect: Rect): void
  remove(fx: FxApi, rect: Rect, ghost: Ghost): void
}
