import { describe, expect, it } from 'vitest'
import { CHAOS_LEVELS, chaosLevel, clampLevel, MAX_LEVEL, throttle, wiggleFrames } from './chaos'
import { parseChaosPrefs } from './prefs'

describe('chaos levels', () => {
  it('get stronger from Subtle to Very, Very Annoying', () => {
    expect(CHAOS_LEVELS).toHaveLength(5)
    for (let i = 1; i < CHAOS_LEVELS.length; i++) {
      const a = CHAOS_LEVELS[i - 1]
      const b = CHAOS_LEVELS[i]
      expect(b.wiggleDeg).toBeGreaterThan(a.wiggleDeg)
      expect(b.clickConfetti).toBeGreaterThan(a.clickConfetti)
      expect(b.hoverEveryMs).toBeLessThanOrEqual(a.hoverEveryMs)
    }
    expect(CHAOS_LEVELS[0].shakePx).toBe(0)
    expect(CHAOS_LEVELS[MAX_LEVEL].shakePx).toBeGreaterThan(0)
  })
  it('reduced motion is capped at Subtle; levels are clamped', () => {
    expect(chaosLevel(4, true)).toBe(CHAOS_LEVELS[0])
    expect(chaosLevel(9, false)).toBe(CHAOS_LEVELS[MAX_LEVEL])
    expect(clampLevel(-3)).toBe(0)
    expect(clampLevel(Number.NaN)).toBe(0)
  })
  it('a wiggle starts and ends at rest', () => {
    const f = wiggleFrames(CHAOS_LEVELS[2])
    expect(f[0].transform).toBe('rotate(0deg) scale(1)')
    expect(f.at(-1)?.transform).toBe('rotate(0deg) scale(1)')
  })
  it('throttle lets one reaction through per interval', () => {
    const last = { at: 0 }
    expect(throttle(last, 1000, 100)).toBe(true)
    expect(throttle(last, 1050, 100)).toBe(false)
    expect(throttle(last, 1101, 100)).toBe(true)
  })
  it('prefs: locked and off by default; bad saved values fall back', () => {
    expect(parseChaosPrefs(null)).toEqual({ unlocked: false, enabled: false, level: 1 })
    expect(parseChaosPrefs('{"unlocked":true,"enabled":true,"level":12}')).toEqual({ unlocked: true, enabled: true, level: 4 })
    expect(parseChaosPrefs('nope').enabled).toBe(false)
  })
})
