import { describe, expect, it } from 'vitest'
import { formatDuration, joinUrl, resolvePublicBase } from './format'

describe('resolvePublicBase', () => {
  const origin = 'http://localhost:8090'
  it('prefers the runtime (tunnel) URL, then the build-time URL, then the origin', () => {
    expect(resolvePublicBase('https://abc.trycloudflare.com/', 'https://build.example', origin)).toBe('https://abc.trycloudflare.com')
    expect(resolvePublicBase('', 'https://build.example/', origin)).toBe('https://build.example')
    expect(resolvePublicBase(null, undefined, origin)).toBe(origin)
    expect(resolvePublicBase('  ', '  ', origin)).toBe(origin)
  })
  it('builds join links', () => {
    expect(joinUrl('https://abc.trycloudflare.com', 'K7RM')).toBe('https://abc.trycloudflare.com/join/K7RM')
  })
})

describe('formatDuration', () => {
  it('formats m:ss', () => {
    expect(formatDuration(65)).toBe('1:05')
    expect(formatDuration(600)).toBe('10:00')
  })
})
