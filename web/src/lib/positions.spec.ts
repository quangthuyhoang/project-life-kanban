// Tests for card positions.
import { describe, expect, it } from 'vitest'
import { endPosition, positionBetween } from '@/lib/positions'

describe('positions', () => {
  it('goes after the last card, or starts at one step', () => {
    expect(endPosition([])).toBe(1000)
    expect(endPosition([3000, 1000])).toBe(4000)
  })

  it.each([
    [null, null, 1000],
    [null, 1000, 0],
    [2000, null, 3000],
    [1000, 2000, 1500],
  ])('places a card between %j and %j at %j', (before, after, expected) => {
    expect(positionBetween(before, after)).toBe(expected)
  })
})
