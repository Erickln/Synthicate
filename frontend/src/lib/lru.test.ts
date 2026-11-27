import { describe, expect, it } from 'vitest'
import { LruCache } from './lru'

describe('LruCache', () => {
  it('keeps at most max entries, dropping the least recently used', () => {
    const c = new LruCache<string, number>(2)
    c.set('a', 1)
    c.set('b', 2)
    expect(c.get('a')).toBe(1) // a is now the most recent
    c.set('c', 3)
    expect(c.has('b')).toBe(false)
    expect(c.has('a') && c.has('c')).toBe(true)
    expect(c.size).toBe(2)
  })
  it('stores null values (e.g. "no lyrics") and overwrites keys', () => {
    const c = new LruCache<string, number | null>(3)
    c.set('x', null)
    expect(c.has('x')).toBe(true)
    expect(c.get('x')).toBeNull()
    c.set('x', 5)
    expect(c.get('x')).toBe(5)
    expect(c.size).toBe(1)
  })
})
