import { describe, expect, it } from 'vitest'
import { currentLineIndex, looksLikeImport, timelinePosition } from './lyrics'

const lines = [
  { startMs: 1000, text: 'a' },
  { startMs: 2500, text: 'b' },
  { startMs: 4000, text: 'c' },
]

describe('lyrics timing', () => {
  it('finds the line being sung', () => {
    expect(currentLineIndex(lines, 0)).toBe(-1)
    expect(currentLineIndex(lines, 1000)).toBe(0)
    expect(currentLineIndex(lines, 3999)).toBe(1)
    expect(currentLineIndex(lines, 99999)).toBe(2)
    expect(currentLineIndex([], 5)).toBe(-1)
  })
  it('follows the shared timeline (paused-aware)', () => {
    expect(timelinePosition({ positionMs: 5000, receivedAt: 1000, paused: false }, 3000)).toBe(7000)
    expect(timelinePosition({ positionMs: 5000, receivedAt: 1000, paused: true }, 3000)).toBe(5000)
  })
})

describe('looksLikeImport', () => {
  it('tells links/IDs from search words', () => {
    expect(looksLikeImport('https://music.youtube.com/watch?v=8wO83R4vsXk')).toBe(true)
    expect(looksLikeImport('https://youtu.be/8wO83R4vsXk')).toBe(true)
    expect(looksLikeImport('PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i')).toBe(true)
    expect(looksLikeImport('daft punk get lucky')).toBe(false)
    expect(looksLikeImport('https://example.com/x')).toBe(false)
    expect(looksLikeImport('PLAY that song')).toBe(false)
  })
})
