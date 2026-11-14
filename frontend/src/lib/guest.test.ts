import { describe, expect, it } from 'vitest'
import { addBlockReason, myPendingCount, normalizeQuery, songStatus } from './guest'
import { item } from './testData'

describe('songStatus', () => {
  const a = item('a')
  const auto = item('r', { isAutoplay: true, addedBy: null, votes: 0 })
  it('reports playing, queued, autoplay and new songs', () => {
    expect(songStatus(a.song, [], a)).toEqual({ kind: 'playing' })
    expect(songStatus(a.song, [a], null)).toEqual({ kind: 'queued', item: a })
    expect(songStatus(auto.song, [a, auto], null)).toEqual({ kind: 'autoplay', item: auto })
    expect(songStatus(item('z').song, [a, auto], null)).toEqual({ kind: 'add' })
  })
})

describe('myPendingCount', () => {
  it('counts only my real requests', () => {
    const q = [
      item('a', { addedByMe: true }),
      item('b', { addedByMe: true }),
      item('c'),
      item('r', { isAutoplay: true, addedBy: null, addedByMe: false }),
    ]
    expect(myPendingCount(q)).toBe(2)
  })
})

describe('addBlockReason', () => {
  it('blocks on lock first, then the 3-song cap', () => {
    expect(addBlockReason(false, 2)).toBeNull()
    expect(addBlockReason(false, 3)).toBe('cap')
    expect(addBlockReason(true, 0)).toBe('locked')
    expect(addBlockReason(true, 3)).toBe('locked')
  })
})

describe('normalizeQuery', () => {
  it('trims and collapses whitespace', () => {
    expect(normalizeQuery('  daft   punk ')).toBe('daft punk')
  })
})
