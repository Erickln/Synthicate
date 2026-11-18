import { describe, expect, it } from 'vitest'
import { clampCrossfade, endedOnTime, fadeFor, fadeGains, parseCrossfade, shouldStartNext, transitionFade } from './crossfade'

describe('crossfade setting', () => {
  it('is Off by default and clamps to 1–12 s', () => {
    expect(parseCrossfade(null)).toBe(0)
    expect(parseCrossfade('')).toBe(0)
    expect(parseCrossfade('0')).toBe(0)
    expect(parseCrossfade('junk')).toBe(0)
    expect(parseCrossfade('5')).toBe(5)
    expect(parseCrossfade('40')).toBe(12)
    expect(clampCrossfade(0.4)).toBe(1)
  })
})

describe('fadeGains', () => {
  it('is equal-power from all-old to all-new', () => {
    expect(fadeGains(0)).toEqual({ out: 1, in: 0 })
    const mid = fadeGains(0.5)
    expect(mid.out).toBeCloseTo(Math.SQRT1_2)
    expect(mid.out ** 2 + mid.in ** 2).toBeCloseTo(1)
    expect(fadeGains(1).in).toBe(1)
    expect(fadeGains(1).out).toBeCloseTo(0)
    expect(fadeGains(7)).toEqual(fadeGains(1))
  })
})

describe('when the host starts the next song', () => {
  it('starts the fade X seconds before the end, never more than half a short song', () => {
    expect(shouldStartNext(5, 200, 194)).toBe(false)
    expect(shouldStartNext(5, 200, 195)).toBe(true)
    expect(shouldStartNext(0, 200, 199)).toBe(false)
    expect(fadeFor(12, 10)).toBe(5)
    expect(shouldStartNext(12, 10, 4)).toBe(false)
    expect(shouldStartNext(12, 10, 5)).toBe(true)
    expect(shouldStartNext(5, 0, 0)).toBe(false) // duration unknown yet
  })
})

describe('transitionFade', () => {
  it('natural change: the full fade, limited by what is left of the old song', () => {
    expect(transitionFade(5, 5, true)).toBe(5)
    expect(transitionFade(5, 3, true)).toBe(3)
  })
  it('skip: a quick 1 s fade; Off or an old song already over: a cut', () => {
    expect(transitionFade(5, 120, false)).toBe(1)
    expect(transitionFade(0, 120, false)).toBe(0)
    expect(transitionFade(5, 0, true)).toBe(0)
  })
  it('guests tell an on-time change from a skip by what was left', () => {
    expect(endedOnTime(4, 5)).toBe(true)
    expect(endedOnTime(60, 5)).toBe(false)
  })
})
