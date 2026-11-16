import { describe, expect, it } from 'vitest'
import { clampSplit, splitFromPointer } from './split'

describe('split', () => {
  it('clamps the left column to 30–75 %', () => {
    expect(clampSplit(10)).toBe(30)
    expect(clampSplit(90)).toBe(75)
    expect(clampSplit(55.55)).toBe(55.6)
  })
  it('maps the pointer to a percentage of the container', () => {
    expect(splitFromPointer(600, 100, 1000)).toBe(50)
    expect(splitFromPointer(0, 100, 1000)).toBe(30)
  })
})
