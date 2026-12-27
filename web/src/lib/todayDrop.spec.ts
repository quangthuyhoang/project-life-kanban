// Tests for reading a move on Today against a list that may have changed since the user saw it.
import { describe, expect, it } from 'vitest'
import { readTodayDrop } from '@/lib/todayDrop'
import { candidate } from '@/stores/today.fixtures'
import type { TodayCandidate } from '@/api/types'

const row = (card_id: string, overrides: Partial<TodayCandidate> = {}): TodayCandidate =>
  candidate({ card_id, title: card_id.toUpperCase(), ...overrides })

/** Rows pinned in the order given, 1000 apart. */
const ranked = (ids: string): TodayCandidate[] =>
  [...ids].map((id, index) => row(id, { rank: (index + 1) * 1000 }))

/** The same rows in another order, their ranks kept. */
const rearranged = (rows: readonly TodayCandidate[], ids: string): TodayCandidate[] =>
  [...ids].flatMap((id) => rows.find((other) => other.card_id === id) ?? [])

const drop = (
  seen: readonly TodayCandidate[],
  sorted: string,
  live: readonly TodayCandidate[],
  cardId = 'c',
) => {
  const result = readTodayDrop(cardId, seen, [...sorted], live)
  return result.status === 'move' ? result.order.join('') : result
}

const seen = ranked('abcdefgh')

describe('readTodayDrop', () => {
  it('gives the order as dropped when the list has not changed', () => {
    expect(drop(seen, 'abdcefgh', seen)).toBe('abdcefgh')
    expect(drop(seen, 'cabdefgh', seen)).toBe('cabdefgh')
    expect(drop(seen, 'abdefghc', seen)).toBe('abdefghc')
  })

  it('moves only that card in a list reordered meanwhile: after the one above', () => {
    expect(drop(seen, 'abdcefgh', rearranged(seen, 'hgbcdefa'))).toBe('hgbdcefa')
  })

  it('goes before the one below when the one above has left', () => {
    // Dropped between d and e, and d has gone.
    expect(drop(seen, 'abdcefgh', rearranged(seen, 'ehabcfg'))).toBe('cehabfg')
  })

  it.each([
    ['the top', 'cabdefgh', 'defghc', 'cdefgh'],
    ['the bottom', 'abdefghc', 'cabdef', 'abdefc'],
  ])('goes to %s when the cards on both sides have left', (_, sorted, live, expected) => {
    expect(drop(seen, sorted, rearranged(seen, live))).toBe(expected)
  })

  it('writes nothing when the card was put back where it was', () => {
    expect(drop(seen, 'abcdefgh', rearranged(seen, 'hgfedcba'))).toEqual({ status: 'nothing' })
  })

  it('writes nothing when the card is already where it was dropped', () => {
    const live = rearranged(seen, 'abdcefgh').map((other) =>
      other.card_id === 'c' ? { ...other, rank: 4500 } : other,
    )
    expect(drop(seen, 'abdcefgh', live)).toEqual({ status: 'nothing' })
  })

  it.each([
    ['has left the list', seen.filter((other) => other.card_id !== 'c'), 'no longer on your'],
    [
      'was marked done',
      seen.map((other) =>
        other.card_id === 'c' ? { ...other, done_at: '2026-12-26T18:00:00Z' } : other,
      ),
      'marked done meanwhile',
    ],
    [
      'was moved',
      rearranged(seen, 'cabdefgh').map((other) =>
        other.card_id === 'c' ? { ...other, rank: 500 } : other,
      ),
      'changed place',
    ],
  ])('refuses, saying so, when the card %s', (_, live, why) => {
    const result = drop(seen, 'abdcefgh', live)
    expect(result).toMatchObject({ status: 'refused' })
    expect(JSON.stringify(result)).toContain(why)
    expect(JSON.stringify(result)).toContain('“C”')
  })

  it('takes a renumbering for no move of the card', () => {
    const live = seen.map((other, index) => ({ ...other, rank: index + 1 }))
    expect(drop(seen, 'abdcefgh', live)).toBe('abdcefgh')
  })

  it('takes new neighbors for no move of the card', () => {
    const live = [...seen.slice(0, 2), row('z', { rank: 2500 }), ...seen.slice(2)]
    expect(drop(seen, 'abdcefgh', live)).toBe('abzdcefgh')
  })

  it('moves a card that was done when it was picked up', () => {
    const done = seen.map((other) =>
      other.card_id === 'c' ? { ...other, done_at: '2026-12-26T18:00:00Z' } : other,
    )
    expect(drop(done, 'abdcefgh', done)).toBe('abdcefgh')
  })
})
