import { describe, expect, it } from 'vitest'
import { addBlockReason, myPendingCount, normalizeQuery, powersOf, protectedIds, songStatus } from './guest'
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
  it('blocks on lock first, then the host-set limit (0 = unlimited)', () => {
    expect(addBlockReason(false, 50, 0)).toBeNull()
    expect(addBlockReason(false, 1, 2)).toBeNull()
    expect(addBlockReason(false, 2, 2)).toBe('cap')
    expect(addBlockReason(false, 5, 2)).toBe('cap') // limit lowered below what they have
    expect(addBlockReason(true, 0, 0)).toBe('locked')
    expect(addBlockReason(true, 3, 3)).toBe('locked')
  })
})

describe('normalizeQuery', () => {
  it('trims and collapses whitespace', () => {
    expect(normalizeQuery('  daft   punk ')).toBe('daft punk')
  })
})

describe('powersOf / protectedIds', () => {
  it('gives the co-host host powers', () => {
    expect(powersOf('cohost')).toBe('host')
    expect(powersOf('host')).toBe('host')
    expect(powersOf('moderator')).toBe('moderator')
    expect(powersOf('guest')).toBe('none')
    expect(powersOf(null)).toBe('none')
  })
  it('lets the (co-)host ban moderators but not other hosts; moderators ban no staff', () => {
    const roster = [
      { publicId: 'h', role: 'host' },
      { publicId: 'c', role: 'cohost' },
      { publicId: 'm', role: 'moderator' },
      { publicId: 'g', role: 'guest' },
    ]
    expect([...protectedIds(roster, 'host')].sort()).toEqual(['c', 'h'])
    expect([...protectedIds(roster, 'moderator')].sort()).toEqual(['c', 'h', 'm'])
  })
})
