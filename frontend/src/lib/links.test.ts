import { describe, expect, it } from 'vitest'
import { artistUrl, songUrl } from './links'

describe('links', () => {
  it('songs open on YouTube Music, videos on YouTube', () => {
    expect(songUrl({ videoId: 'abcdefghijk', kind: 'song' })).toBe('https://music.youtube.com/watch?v=abcdefghijk')
    expect(songUrl({ videoId: 'abcdefghijk' })).toBe('https://music.youtube.com/watch?v=abcdefghijk')
    expect(songUrl({ videoId: 'abcdefghijk', kind: 'video' })).toBe('https://www.youtube.com/watch?v=abcdefghijk')
  })
  it('artists open their channel, or a search when the ID is unknown', () => {
    expect(artistUrl({ artist: 'Daft Punk', artistId: 'UCabc_DEF-1' })).toBe('https://music.youtube.com/channel/UCabc_DEF-1')
    expect(artistUrl({ artist: 'Daft Punk, Pharrell Williams' })).toBe('https://music.youtube.com/search?q=Daft%20Punk')
    expect(artistUrl({ artist: 'X', artistId: 'bad/../id' })).toBe('https://music.youtube.com/search?q=X')
  })
})
