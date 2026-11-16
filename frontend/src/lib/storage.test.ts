import { beforeEach, describe, expect, it } from 'vitest'
import { legacyKey, readKey, removeKey } from './storage'

class MemStorage {
  m = new Map<string, string>()
  getItem(k: string) {
    return this.m.get(k) ?? null
  }
  setItem(k: string, v: string) {
    this.m.set(k, v)
  }
  removeItem(k: string) {
    this.m.delete(k)
  }
}

describe('storage key migration', () => {
  let ls: MemStorage
  beforeEach(() => {
    ls = new MemStorage()
    ;(globalThis as unknown as { window: { localStorage: MemStorage } }).window = { localStorage: ls }
  })
  it('maps syn.* to the pre-rename dj.* key', () => {
    expect(legacyKey('syn.guestId')).toBe('dj.guestId')
    expect(legacyKey('other')).toBeNull()
  })
  it('reads old dj.* values once and copies them to syn.*', () => {
    ls.setItem('dj.guestId', 'uuid-1')
    expect(readKey('syn.guestId')).toBe('uuid-1')
    expect(ls.getItem('syn.guestId')).toBe('uuid-1')
    ls.setItem('syn.volume', 'new')
    ls.setItem('dj.volume', 'old')
    expect(readKey('syn.volume')).toBe('new')
  })
  it('removing a key also removes its old name', () => {
    ls.setItem('dj.hostToken.ABCD', 't')
    ls.setItem('syn.hostToken.ABCD', 't')
    removeKey('syn.hostToken.ABCD')
    expect(ls.getItem('dj.hostToken.ABCD')).toBeNull()
    expect(ls.getItem('syn.hostToken.ABCD')).toBeNull()
  })
})
