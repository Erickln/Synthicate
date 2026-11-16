import { describe, expect, it } from 'vitest'
import { stepVolume } from './volume'

describe('stepVolume', () => {
  it('moves by 5, snapping to the grid and clamping to 0–100', () => {
    expect(stepVolume({ level: 50, muted: false }, 1)).toEqual({ level: 55, muted: false })
    expect(stepVolume({ level: 52, muted: false }, 1)).toEqual({ level: 55, muted: false })
    expect(stepVolume({ level: 52, muted: false }, -1)).toEqual({ level: 50, muted: false })
    expect(stepVolume({ level: 98, muted: false }, 1)).toEqual({ level: 100, muted: false })
    expect(stepVolume({ level: 3, muted: false }, -1)).toEqual({ level: 0, muted: false })
  })
  it('a + press while muted starts from 0 and unmutes', () => {
    expect(stepVolume({ level: 70, muted: true }, 1)).toEqual({ level: 5, muted: false })
  })
})
