// Tests for the changes laid over the Today list while the server catches up.
import { describe, expect, it } from 'vitest'
import { placeAfter, unpin } from '@/lib/todayList'
import type { TodayCandidate } from '@/api/types'
import { candidate } from '@/stores/today.fixtures'

const ids = (rows: readonly TodayCandidate[]): string[] => rows.map((row) => row.card_id)
const rows = ['a', 'b', 'c'].map((card_id) => candidate({ card_id }))

describe('placeAfter', () => {
  it('goes after the last card that was above it and is still there', () => {
    const moved = candidate({ card_id: 'x' })
    expect(ids(placeAfter(rows, moved, ['a', 'b']))).toEqual(['a', 'b', 'x', 'c'])
    expect(ids(placeAfter(rows, moved, ['a', 'gone']))).toEqual(['a', 'x', 'b', 'c'])
    expect(ids(placeAfter(rows, moved, []))).toEqual(['x', 'a', 'b', 'c'])
  })

  it('moves a row that is already listed', () => {
    expect(ids(placeAfter(rows, candidate({ card_id: 'a' }), ['b']))).toEqual(['b', 'a', 'c'])
  })
})

describe('unpin', () => {
  it('keeps a card that another rule lists, unranked', () => {
    const pinned = candidate({ card_id: 'a', rank: 1, reasons: ['due', 'pinned'] })
    expect(unpin([pinned], 'a')).toEqual([{ ...pinned, rank: null, reasons: ['due'] }])
  })

  it.each([
    ['only pinned', { reasons: ['pinned'] }],
    ['only carried over', { reasons: ['carried_over'] }],
    ['done', { reasons: ['due', 'pinned'], done_at: '2026-12-26T18:00:00Z' }],
  ])('removes a card that was %s', (_, overrides) => {
    expect(unpin([candidate({ card_id: 'a', ...overrides })], 'a')).toEqual([])
  })
})
