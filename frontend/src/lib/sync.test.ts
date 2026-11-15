import { describe, expect, it } from 'vitest'
import { expectedPositionMs, looksLikeAd, needsSeek } from './sync'
import { isSilent, parseVolume } from './prefs'

describe('expectedPositionMs', () => {
  it('advances with the local clock while playing and freezes while paused', () => {
    expect(expectedPositionMs({ positionMs: 30000, receivedAt: 1000, paused: false }, 3500)).toBe(32500)
    expect(expectedPositionMs({ positionMs: 30000, receivedAt: 1000, paused: true }, 9999)).toBe(30000)
    expect(expectedPositionMs({ positionMs: 0, receivedAt: 5000, paused: false }, 4000)).toBe(0) // never negative
  })
})

describe('needsSeek', () => {
  it('only seeks beyond the tolerance', () => {
    expect(needsSeek(30000, 29000)).toBe(false)
    expect(needsSeek(30000, 31400)).toBe(false)
    expect(needsSeek(30000, 28000)).toBe(true)
    expect(needsSeek(30000, 32000)).toBe(true)
  })
})

describe('looksLikeAd', () => {
  it('flags a "playing" player whose position does not move', () => {
    expect(looksLikeAd(5000, 5100, 2000, true)).toBe(true)
    expect(looksLikeAd(5000, 7000, 2000, true)).toBe(false)
    expect(looksLikeAd(5000, 5000, 2000, false)).toBe(false) // paused/buffering is not an ad
    expect(looksLikeAd(5000, 5000, 500, true)).toBe(false) // too soon to tell
  })
})

describe('parseVolume', () => {
  it('defaults to full volume and clamps bad values', () => {
    expect(parseVolume(null)).toEqual({ level: 100, muted: false })
    expect(parseVolume('{"level":42,"muted":true}')).toEqual({ level: 42, muted: true })
    expect(parseVolume('{"level":500}')).toEqual({ level: 100, muted: false })
    expect(parseVolume('{"level":-3}')).toEqual({ level: 0, muted: false })
    expect(parseVolume('nope')).toEqual({ level: 100, muted: false })
  })
})

describe('isSilent', () => {
  it('treats the slider at 0 as muted, not just the mute button', () => {
    expect(isSilent({ level: 0, muted: false })).toBe(true)
    expect(isSilent({ level: 40, muted: true })).toBe(true)
    expect(isSilent({ level: 1, muted: false })).toBe(false)
  })
})
