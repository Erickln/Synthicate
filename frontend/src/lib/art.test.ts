import { describe, expect, it } from 'vitest'
import { artSources, ytThumb } from './art'

describe('artSources', () => {
  it('tries the stored link first, then the plain YouTube thumbnail', () => {
    expect(artSources('https://yt3.googleusercontent.com/a=w544-h544', 'aaaaaaaaaaa')).toEqual([
      'https://yt3.googleusercontent.com/a=w544-h544',
      'https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg',
    ])
  })
  it('no link: just the thumbnail; no duplicates; bad ids skipped', () => {
    expect(artSources('', 'aaaaaaaaaaa')).toEqual(['https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg'])
    expect(artSources(ytThumb('aaaaaaaaaaa'), 'aaaaaaaaaaa')).toHaveLength(1)
    expect(artSources(undefined, 'bad id')).toEqual([])
  })
})
