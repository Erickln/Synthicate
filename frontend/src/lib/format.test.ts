import { describe, expect, it } from 'vitest'
import { formatDuration, joinUrl, largeArt, resolvePublicBase, voteState } from './format'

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

describe('largeArt', () => {
  it('asks YouTube Music art for a bigger size', () => {
    expect(largeArt('https://lh3.googleusercontent.com/abc=w120-h120-l90-rj')).toBe('https://lh3.googleusercontent.com/abc=w544-h544-l90-rj')
    expect(largeArt('https://yt3.ggpht.com/x=w60-h60', 1080)).toBe('https://yt3.ggpht.com/x=w1080-h1080')
  })
  it('upgrades small video stills to hqdefault and keeps others', () => {
    expect(largeArt('https://i.ytimg.com/vi/abc/mqdefault.jpg')).toBe('https://i.ytimg.com/vi/abc/hqdefault.jpg')
    expect(largeArt('https://i.ytimg.com/vi/abc/default.jpg?sqp=1')).toBe('https://i.ytimg.com/vi/abc/hqdefault.jpg')
    expect(largeArt('https://i.ytimg.com/vi/abc/sddefault.jpg')).toBe('https://i.ytimg.com/vi/abc/sddefault.jpg')
    expect(largeArt(undefined)).toBe('')
  })
})

describe('voteState', () => {
  it('locks the vote for whoever imported the song', () => {
    expect(voteState({ votedByMe: false, canVote: false })).toBe('locked')
    expect(voteState({ votedByMe: true, canVote: true })).toBe('voted')
    expect(voteState({ votedByMe: false, canVote: true })).toBe('open')
    expect(voteState({ votedByMe: false })).toBe('open') // older servers without canVote
  })
})
