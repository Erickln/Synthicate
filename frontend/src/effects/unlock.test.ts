import { describe, expect, it } from 'vitest'
import { registerClick } from './unlock'

describe('registerClick', () => {
  it('triggers on the 10th quick click and resets', () => {
    let times: number[] = []
    let triggered = false
    for (let i = 0; i < 10; i++) ({ times, triggered } = registerClick(times, 1000 + i * 200))
    expect(triggered).toBe(true)
    expect(times).toEqual([])
  })
  it('slow clicks never trigger', () => {
    let times: number[] = []
    let triggered = false
    for (let i = 0; i < 20; i++) {
      ;({ times, triggered } = registerClick(times, i * 600))
      expect(triggered).toBe(false)
    }
  })
})
