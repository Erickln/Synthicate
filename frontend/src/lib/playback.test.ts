import { describe, expect, it } from 'vitest'
import { decideLoad, PlayerState, queueKey, reactToState, resumeSucceeded, shouldKickOff } from './playback'
import { item } from './testData'

describe('decideLoad', () => {
  const a = item('a')
  it('cues before the party starts and loads after', () => {
    expect(decideLoad(a, null, false)).toEqual({ kind: 'cue', videoId: a.song.videoId, itemId: 'a' })
    expect(decideLoad(a, null, true)).toEqual({ kind: 'load', videoId: a.song.videoId, itemId: 'a' })
  })
  it('plays a cued item once started, and is a no-op for the same loaded item', () => {
    expect(decideLoad(a, { id: 'a', mode: 'cued' }, true)).toEqual({ kind: 'play' })
    expect(decideLoad(a, { id: 'a', mode: 'loaded' }, true)).toEqual({ kind: 'none' })
    expect(decideLoad(a, { id: 'a', mode: 'cued' }, false)).toEqual({ kind: 'none' })
  })
  it('loads a new item and stops when nothing plays', () => {
    expect(decideLoad(item('b'), { id: 'a', mode: 'loaded' }, true).kind).toBe('load')
    expect(decideLoad(null, { id: 'a', mode: 'loaded' }, true)).toEqual({ kind: 'stop' })
    expect(decideLoad(null, null, true)).toEqual({ kind: 'none' })
  })
})

describe('shouldKickOff', () => {
  const q = [item('a'), item('b')]
  it('kicks off once per queue state when idle and started', () => {
    expect(shouldKickOff(true, null, q, null)).toBe(true)
    expect(shouldKickOff(true, null, q, queueKey(q))).toBe(false)
    expect(shouldKickOff(true, null, [item('c'), ...q], queueKey(q))).toBe(true)
  })
  it('never kicks off before start, while playing, or with an empty queue', () => {
    expect(shouldKickOff(false, null, q, null)).toBe(false)
    expect(shouldKickOff(true, item('x'), q, null)).toBe(false)
    expect(shouldKickOff(true, null, [], null)).toBe(false)
  })
})

describe('reactToState', () => {
  const base = { started: true, pauseRequested: false, serverPaused: false }
  it('pops the next song on ENDED', () => {
    expect(reactToState(PlayerState.Ended, base)).toBe('pop_next')
  })
  it('reports pauses the app did not request (clicks inside the iframe)', () => {
    expect(reactToState(PlayerState.Paused, base)).toBe('report_pause')
    expect(reactToState(PlayerState.Paused, { ...base, pauseRequested: true })).toBe('none')
    expect(reactToState(PlayerState.Paused, { ...base, serverPaused: true })).toBe('none')
  })
  it('reports a resume when playing while the server thinks we are paused', () => {
    expect(reactToState(PlayerState.Playing, { ...base, serverPaused: true })).toBe('report_resume')
    expect(reactToState(PlayerState.Playing, base)).toBe('none')
  })
  it('ignores everything before the party starts', () => {
    expect(reactToState(PlayerState.Ended, { ...base, started: false })).toBe('none')
    expect(reactToState(PlayerState.Paused, { ...base, started: false })).toBe('none')
  })
})

describe('resumeSucceeded', () => {
  it('only counts real, unmuted playback', () => {
    expect(resumeSucceeded(PlayerState.Playing, false)).toBe(true)
    expect(resumeSucceeded(PlayerState.Playing, true)).toBe(false)
    expect(resumeSucceeded(PlayerState.Unstarted, false)).toBe(false)
    expect(resumeSucceeded(null, false)).toBe(false)
  })
})
