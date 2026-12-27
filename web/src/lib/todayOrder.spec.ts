// Tests for planRanks: after its writes the server must return exactly the order that was asked for.
import { describe, expect, it } from 'vitest'
import { planRanks, type Ranked, type RankWrite } from '@/lib/todayOrder'

/** As the database orders a day: ranked first, then the rest in their natural order. */
function serverOrder(rows: readonly Ranked[], writes: readonly RankWrite[]): string[] {
  const natural = [...rows].sort((a, b) => a.card_id.localeCompare(b.card_id))
  const ranks = new Map(writes.map((write) => [write.cardId, write.rank]))
  const rank = (row: Ranked): number => ranks.get(row.card_id) ?? row.rank ?? Infinity
  return natural
    .sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b)))
    .map((row) => row.card_id)
}

/** A list as shown: `ranks` for the first cards, the others unranked, named in natural order. */
function list(count: number, ...ranks: number[]): Ranked[] {
  return 'abcdefgh'
    .slice(0, count)
    .split('')
    .map((card_id, index) => ({ card_id, rank: ranks[index] ?? null }))
}

function permutations(items: readonly string[]): string[][] {
  if (items.length <= 1) return [[...items]]
  return items.flatMap((item) =>
    permutations(items.filter((other) => other !== item)).map((rest) => [item, ...rest]),
  )
}

const written = (rows: readonly Ranked[], order: string): string =>
  planRanks(rows, order.split(''))
    .map((write) => write.cardId)
    .join('')

describe('planRanks', () => {
  it.each([0, 1, 2, 3, 5])('keeps every order of five cards with %i ranked', (ranked) => {
    const rows = list(5, ...[1000, 2000, 3000, 4000, 5000].slice(0, ranked))
    for (const order of permutations(rows.map((row) => row.card_id))) {
      expect(serverOrder(rows, planRanks(rows, order))).toEqual(order)
    }
  })

  it('writes nothing when nothing moved', () => {
    expect(written(list(5, 1000, 2000), 'abcde')).toBe('')
    expect(written(list(5), 'abcde')).toBe('')
  })

  it('moves a card between two pins with one write, at the midpoint', () => {
    expect(planRanks(list(5, 1000, 2000), 'aebcd'.split(''))).toEqual([{ cardId: 'e', rank: 1500 }])
  })

  it('pins only down to the last card that is out of the natural order', () => {
    expect(written(list(5), 'bacde')).toBe('b')
    expect(written(list(5), 'acbde')).toBe('ac')
    expect(written(list(5, 1000, 2000), 'abdce')).toBe('d')
  })

  it('keeps the ranks that already increase and rewrites the rest', () => {
    expect(written(list(4, 1000, 2000, 3000, 4000), 'bcda')).toBe('a')
    expect(written(list(4, 1000, 2000, 3000, 4000), 'dabc')).toBe('d')
  })

  it('rewrites the whole head past every rank when there is no room left between two', () => {
    const rows = list(3, 1000, 1000 + 2e-6)
    const writes = planRanks(rows, ['a', 'c', 'b'])
    expect(writes.map((write) => write.cardId)).toEqual(['a', 'c', 'b'])
    // Past every old rank, so no write lands next to one and makes the server renumber.
    expect(Math.min(...writes.map((write) => write.rank))).toBeGreaterThan(1000 + 2e-6)
    expect(serverOrder(rows, writes)).toEqual(['a', 'c', 'b'])
  })

  it('never writes a card onto a rank another still holds at that moment', () => {
    // 'c' moves to the end; 'a' would take its 500 before it has left, and the server renumber.
    const rows: Ranked[] = [
      { card_id: 'c', rank: 500 },
      { card_id: 'e', rank: 1500 },
      { card_id: 'a', rank: null },
      { card_id: 'b', rank: null },
      { card_id: 'd', rank: null },
    ]
    const held = new Map(rows.map((row) => [row.card_id, row.rank]))
    for (const { cardId, rank } of planRanks(rows, ['a', 'b', 'd', 'e', 'c'])) {
      held.delete(cardId)
      expect([...held.values()]).not.toContain(rank)
      held.set(cardId, rank)
    }
  })
})
