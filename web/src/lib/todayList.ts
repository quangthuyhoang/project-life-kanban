// Pure changes to the Today list, laid over what the database returned until it has caught up.
import type { TodayCandidate } from '@/api/types'
import type { RankWrite } from '@/lib/todayOrder'

export type Rows = readonly TodayCandidate[]

const PIN_REASONS: readonly string[] = ['pinned', 'carried_over']

export function isDone(row: TodayCandidate): boolean {
  return row.done_at !== null || row.column_category === 'done'
}

/** Whether there is a pin of the caller's to remove. */
export function isPinned(row: TodayCandidate): boolean {
  return row.reasons.some((reason) => PIN_REASONS.includes(reason))
}

function replace(rows: Rows, cardId: string, patch: Partial<TodayCandidate>): Rows {
  return rows.map((row) => (row.card_id === cardId ? { ...row, ...patch } : row))
}

/** `rank` is for a card that had none: "done" pins it, and this is the rank it is pinned at. */
export function markDone(rows: Rows, cardId: string, doneAt: string, rank: number | null): Rows {
  const next = replace(rows, cardId, { done_at: doneAt, column_category: 'done' })
  return rank === null ? next : pinAt(next, cardId, rank)
}

function withRank(row: TodayCandidate, rank: number): TodayCandidate {
  const reasons = isPinned(row) ? row.reasons : [...row.reasons, 'pinned']
  return { ...row, rank, reasons }
}

function pinAt(rows: Rows, cardId: string, rank: number): Rows {
  return rows.map((row) => (row.card_id === cardId ? withRank(row, rank) : row))
}

export function remove(rows: Rows, cardId: string): Rows {
  return rows.filter((row) => row.card_id !== cardId)
}

/** A card another rule keeps on the list stays; a done one was only there for its pin. */
export function unpin(rows: Rows, cardId: string): Rows {
  const row = rows.find((other) => other.card_id === cardId)
  if (!row) return rows
  const reasons = row.reasons.filter((reason) => !PIN_REASONS.includes(reason))
  if (reasons.length === 0 || isDone(row)) return remove(rows, cardId)
  return replace(rows, cardId, { reasons, rank: null })
}

/** Puts `row` after the last of the cards that were `above` it and are still listed. */
export function placeAfter(rows: Rows, row: TodayCandidate, above: readonly string[]): Rows {
  const others = remove(rows, row.card_id)
  const at = others.reduce(
    (found, other, index) => (above.includes(other.card_id) ? index + 1 : found),
    0,
  )
  return [...others.slice(0, at), row, ...others.slice(at)]
}

/** The list in `order`, with the ranks about to be saved; cards not named keep to the end. */
export function reorder(rows: Rows, order: readonly string[], writes: readonly RankWrite[]): Rows {
  const ranks = new Map(writes.map((write) => [write.cardId, write.rank]))
  const place = (row: TodayCandidate): number => {
    const index = order.indexOf(row.card_id)
    return index === -1 ? order.length : index
  }
  return [...rows]
    .sort((a, b) => place(a) - place(b))
    .map((row) => {
      const rank = ranks.get(row.card_id)
      return rank === undefined ? row : withRank(row, rank)
    })
}
