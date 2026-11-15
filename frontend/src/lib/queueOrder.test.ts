import { describe, expect, it } from 'vitest'
import { applyMove } from './queueOrder'
import { item } from './testData'

describe('applyMove', () => {
  const q = [item('a'), item('b'), item('c'), item('d')]
  const ids = (xs: typeof q) => xs.map((x) => x.id).join('')
  it('moves up and down and pins the moved item only', () => {
    const up = applyMove(q, 3, 0)
    expect(ids(up)).toBe('dabc')
    expect(up[0].pinned).toBe(true)
    expect(up.slice(1).some((x) => x.pinned)).toBe(false)
    expect(ids(applyMove(q, 0, 2))).toBe('bcad')
  })
  it('clamps and ignores no-ops without mutating the input', () => {
    expect(ids(applyMove(q, 1, 99))).toBe('acdb')
    expect(applyMove(q, 2, 2)).toBe(q)
    expect(applyMove(q, 9, 0)).toBe(q)
    expect(ids(q)).toBe('abcd')
  })
})
