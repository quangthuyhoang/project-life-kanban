// Which ranks to save so a reordered Today list comes back in the same order. Only pinned cards
// have a rank; unranked ones follow them in the database's own order.
import { positionBetween } from '@/lib/positions'

export interface Ranked {
  readonly card_id: string
  readonly rank: number | null
}

export interface RankWrite {
  readonly cardId: string
  readonly rank: number
}

/** The API renumbers ranks closer than 1e-6 (card_order.py), which would move later writes. */
const MIN_RANK_GAP = 2e-6

/**
 * The writes, in order, that make `order` stick. `shown` is the list as it is now; `order` holds
 * the same ids rearranged.
 */
export function planRanks(
  shown: readonly Ranked[],
  order: readonly string[],
): readonly RankWrite[] {
  const places = new Map(shown.map((row, index) => [row.card_id, { row, index }]))
  const next = order.flatMap((id) => places.get(id) ?? [])

  // The tail that needs no rank: unranked cards already in the database's order.
  let start = next.length
  while (start > 0) {
    const current = next[start - 1]
    const after = next[start]
    if (!current || current.row.rank !== null) break
    if (after && current.index > after.index) break
    start -= 1
  }
  const head = next.slice(0, start).map(({ row }) => row)

  const kept = longestIncreasing(head)
  const writes: RankWrite[] = []
  const ranks: number[] = []
  let previous: number | null = null
  head.forEach((row, index) => {
    let rank = kept.has(index) ? row.rank : null
    if (rank === null) {
      const anchor = head.find((_, at) => at > index && kept.has(at))?.rank ?? null
      rank = positionBetween(previous, anchor)
      writes.push({ cardId: row.card_id, rank })
    }
    ranks.push(rank)
    previous = rank
  })

  const isCrowded =
    ranks.some((rank, index) => rank - (ranks[index - 1] ?? -Infinity) < MIN_RANK_GAP) ||
    landsOnAnother(shown, writes)
  if (!isCrowded) return writes
  // Rare: write the whole head past every rank in use, so no write lands next to another.
  let last = Math.max(0, ...shown.flatMap((row) => row.rank ?? []))
  return head.map((row) => {
    last = positionBetween(last, null)
    return { cardId: row.card_id, rank: last }
  })
}

/**
 * Whether a write would be put on a rank another card still holds when it is made: the server
 * renumbers then, and the writes after it would no longer mean what they were planned to.
 */
function landsOnAnother(shown: readonly Ranked[], writes: readonly RankWrite[]): boolean {
  const held = new Map(shown.map((row) => [row.card_id, row.rank]))
  return writes.some(({ cardId, rank }) => {
    held.set(cardId, rank)
    return [...held].some(
      ([id, other]) => id !== cardId && other !== null && Math.abs(other - rank) < MIN_RANK_GAP,
    )
  })
}

/** Indexes of the longest run (not necessarily adjacent) whose ranks already increase. */
function longestIncreasing(rows: readonly Ranked[]): ReadonlySet<number> {
  const runs: number[][] = []
  rows.forEach(({ rank }, index) => {
    if (rank === null) return
    let best: number[] = []
    for (const run of runs) {
      const last = rows[run.at(-1) ?? -1]?.rank
      if (last != null && last < rank && run.length > best.length) best = run
    }
    runs.push([...best, index])
  })
  return new Set(runs.reduce<number[]>((a, b) => (b.length > a.length ? b : a), []))
}
