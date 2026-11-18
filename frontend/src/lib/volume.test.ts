import { describe, expect, it } from 'vitest'
import { stepVolume, wheelPixels, wheelVolume } from './volume'

describe('stepVolume', () => {
  it('moves by 5, snapping to the grid and clamping to 0–100', () => {
    expect(stepVolume({ level: 50, muted: false }, 1)).toEqual({ level: 55, muted: false })
    expect(stepVolume({ level: 52, muted: false }, 1)).toEqual({ level: 55, muted: false })
    expect(stepVolume({ level: 52, muted: false }, -1)).toEqual({ level: 50, muted: false })
    expect(stepVolume({ level: 98, muted: false }, 1)).toEqual({ level: 100, muted: false })
    expect(stepVolume({ level: 3, muted: false }, -1)).toEqual({ level: 0, muted: false })
  })
  it('a + press while muted starts from 0 and unmutes', () => {
    expect(stepVolume({ level: 70, muted: true }, 1)).toEqual({ level: 5, muted: false })
  })
})

describe('wheelVolume', () => {
  const v = (level: number, muted = false) => ({ level, muted })
  it('one mouse notch up/down is ±2, clamped to 0–100', () => {
    expect(wheelVolume(v(50), -100, 0).volume).toEqual(v(52))
    expect(wheelVolume(v(50), 100, 0).volume).toEqual(v(48))
    expect(wheelVolume(v(50), -300, 0).volume).toEqual(v(56))
    expect(wheelVolume(v(99), -100, 0).volume).toEqual(v(100))
    expect(wheelVolume(v(1), 100, 0).volume).toEqual(v(0))
    expect(wheelVolume(v(50), -53, 0).volume).toEqual(v(52)) // small-notch mice still count
  })
  it('trackpad deltas add up to whole notches', () => {
    let r = wheelVolume(v(50), -30, 0)
    expect(r.volume).toEqual(v(50))
    r = wheelVolume(r.volume, -30, r.carry)
    r = wheelVolume(r.volume, -30, r.carry)
    expect(r.volume).toEqual(v(50))
    r = wheelVolume(r.volume, -30, r.carry)
    expect(r.volume).toEqual(v(52))
    expect(r.carry).toBe(-20)
  })
  it('wheel up while muted starts from 0; wheel down while muted does nothing', () => {
    expect(wheelVolume(v(70, true), -100, 0).volume).toEqual(v(2))
    expect(wheelVolume(v(70, true), 100, 0).volume).toEqual(v(70, true))
  })
  it('converts line and page deltas to pixels', () => {
    expect(wheelPixels(3, 1)).toBe(120)
    expect(wheelPixels(1, 2)).toBe(800)
    expect(wheelPixels(100, 0)).toBe(100)
  })
})
