// What a card moved on Today asks for. The list was held still or has changed since the user saw it,
// so the move is read as "between these two cards" and made in the list as it is now.
import { isSameSlot, putInSlot, slotOf, type Slot } from '@/lib/boardDrop'
import { isDone, type Rows } from '@/lib/todayList'

export type TodayDrop =
  /** Nothing was moved, or the card is already there. */
  | { readonly status: 'nothing' }
  /** Something else happened to the card meanwhile: nothing is written over it. */
  | { readonly status: 'refused'; readonly message: string }
  | {
      readonly status: 'move'
      /** The whole list as it is now, with this one card moved. */
      readonly order: readonly string[]
      readonly slot: Slot
    }

const idsOf = (rows: Rows): string[] => rows.map((row) => row.card_id)

const isSameOrder = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id, index) => id === b[index])

/** `seen` is the list the user moved the card in, `sorted` its ids as they left them. */
export function readTodayDrop(
  cardId: string,
  seen: Rows,
  sorted: readonly string[],
  live: Rows,
): TodayDrop {
  const taken = seen.find((row) => row.card_id === cardId)
  const before = idsOf(seen)
  if (!taken || isSameOrder(before, sorted)) return { status: 'nothing' }
  const refused = (why: string): TodayDrop => ({
    status: 'refused',
    message: `“${taken.title}” ${why}, so it was not moved.`,
  })
  const card = live.find((row) => row.card_id === cardId)
  if (!card) return refused('is no longer on your Today list')
  const now = idsOf(live)
  const slot = slotOf(sorted, cardId)
  const order = putInSlot(now, cardId, slot)
  if (isSameOrder(order, now)) return { status: 'nothing' }
  if (isDone(card) && !isDone(taken)) return refused('was marked done meanwhile')
  // A new rank alone may be a renumbering, and new neighbors alone other cards moving.
  const isNewRank = card.rank !== taken.rank
  if (isNewRank && !isSameSlot(slotOf(before, cardId), slotOf(now, cardId))) {
    return refused('changed place while you were moving it')
  }
  return { status: 'move', order, slot }
}
