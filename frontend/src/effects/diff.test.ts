import { describe, expect, it } from 'vitest'
import { item } from '../lib/testData'
import { diffQueue, MAX_EVENTS } from './diff'
import { parseEffectsPrefs } from './prefs'

describe('diffQueue', () => {
  it('finds votes, requested adds and removals', () => {
    const prev = [item('a', { votes: 1 }), item('b', { votes: 2 }), item('c')]
    const next = [item('a', { votes: 2 }), item('b', { votes: 1 }), item('d'), item('e', { isAutoplay: true })]
    expect(diffQueue(prev, next)).toEqual([
      { type: 'vote', id: 'a' },
      { type: 'add', id: 'd' }, // autoplay refills (e) are quiet; un-votes (b) too
      { type: 'remove', id: 'c', ghost: { title: 'Song c', thumbnail: '' } },
    ])
  })
  it('caps a big change', () => {
    const next = Array.from({ length: 40 }, (_, i) => item(`n${i}`))
    expect(diffQueue([], next)).toHaveLength(MAX_EVENTS)
  })
})

describe('parseEffectsPrefs', () => {
  it('is off by default and tolerates junk', () => {
    expect(parseEffectsPrefs(null)).toEqual({ enabled: false, set: 'festival', intensity: 1 })
    expect(parseEffectsPrefs('{"enabled":true,"set":"subtle","intensity":1.5}')).toEqual({ enabled: true, set: 'subtle', intensity: 1.5 })
    expect(parseEffectsPrefs('{"intensity":7}').intensity).toBe(1)
  })
})
