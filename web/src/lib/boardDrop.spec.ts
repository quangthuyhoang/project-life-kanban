import { describe, expect, it } from 'vitest'
import { isSameSlot, positionFor, slotAt, slotOf } from '@/lib/boardDrop'

const cards = [
  { id: 'a', position: 10 },
  { id: 'b', position: 20 },
  { id: 'c', position: 30 },
]

describe('slotAt and slotOf', () => {
  it('names the cards on both sides, with null at an end', () => {
    expect(slotAt(['a', 'b'], 0)).toEqual({ above: null, below: 'a' })
    expect(slotAt(['a', 'b'], 1)).toEqual({ above: 'a', below: 'b' })
    expect(slotAt(['a', 'b'], 2)).toEqual({ above: 'b', below: null })
    expect(slotAt([], 0)).toEqual({ above: null, below: null })
  })

  it('finds the slot a card is in, without counting the card itself', () => {
    expect(slotOf(['a', 'b', 'c'], 'b')).toEqual({ above: 'a', below: 'c' })
  })

  it('compares both sides', () => {
    expect(isSameSlot({ above: 'a', below: null }, { above: 'a', below: null })).toBe(true)
    expect(isSameSlot({ above: 'a', below: null }, { above: 'a', below: 'b' })).toBe(false)
    expect(isSameSlot({ above: null, below: 'b' }, { above: 'a', below: 'b' })).toBe(false)
  })
})

describe('positionFor', () => {
  it.each([
    ['at the top', { above: null, below: 'a' }, -990],
    ['between two cards', { above: 'a', below: 'b' }, 15],
    ['at the bottom', { above: 'c', below: null }, 1030],
    ['right after the card above, when a card has come in there', { above: 'a', below: 'c' }, 15],
    ['before the card below, when the card above has gone', { above: 'x', below: 'b' }, 15],
    ['at the top, when the only neighbor, below, has gone', { above: null, below: 'x' }, -990],
    ['at the bottom, when the only neighbor, above, has gone', { above: 'x', below: null }, 1030],
    ['at the bottom, when both neighbors have gone', { above: 'x', below: 'y' }, 1030],
  ])('goes %s', (_, slot, position) => {
    expect(positionFor(cards, slot)).toBe(position)
  })

  it('puts the first card of an empty column at the first step', () => {
    expect(positionFor([], { above: null, below: null })).toBe(1000)
  })
})
