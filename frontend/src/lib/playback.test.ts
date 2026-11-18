import { describe, expect, it } from 'vitest'
import { PlayerState, queueKey, reactToState, shouldKickOff } from './playback'
import { item } from './testData'

describe('shouldKickOff', () => {
  const q = [item('a'), item('b')]
  it('kicks off once per queue state when idle', () => {
    expect(shouldKickOff(true, null, q, null)).toBe(true)
    expect(shouldKickOff(true, null, q, queueKey(q))).toBe(false)
    expect(shouldKickOff(true, null, [item('c'), ...q], queueKey(q))).toBe(true)
  })
  it('never kicks off while playing or with an empty queue', () => {
    expect(shouldKickOff(false, null, q, null)).toBe(false)
    expect(shouldKickOff(true, item('x'), q, null)).toBe(false)
    expect(shouldKickOff(true, null, [], null)).toBe(false)
  })
})

describe('reactToState', () => {
  it('pops on ENDED and reports PLAYING/PAUSED for the shared timeline', () => {
    expect(reactToState(PlayerState.Ended)).toBe('pop_next')
    expect(reactToState(PlayerState.Playing)).toBe('report_playing')
    expect(reactToState(PlayerState.Paused)).toBe('report_paused')
    expect(reactToState(PlayerState.Buffering)).toBe('none')
    expect(reactToState(PlayerState.Cued)).toBe('none')
  })
  it('ignores the PAUSED YouTube reports while a new song is starting (a skip must not pause the party)', () => {
    expect(reactToState(PlayerState.Paused, true)).toBe('none')
    expect(reactToState(PlayerState.Playing, true)).toBe('report_playing')
    expect(reactToState(PlayerState.Ended, true)).toBe('pop_next')
  })
})
