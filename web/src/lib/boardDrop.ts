// Where a card dropped on a board column goes: named by the cards it was dropped between, so that a
// list which changes while the card is held can't put it somewhere else.
import { positionBetween } from '@/lib/positions'

/** The cards a card sits between; null at the top or bottom of a column. */
export interface Slot {
  readonly above: string | null
  readonly below: string | null
}

/** The slot at `index` of a column's cards, the moving card left out. */
export function slotAt(others: readonly string[], index: number): Slot {
  return { above: others[index - 1] ?? null, below: others[index] ?? null }
}

/** The slot a card is in now. */
export function slotOf(order: readonly string[], cardId: string): Slot {
  const index = order.indexOf(cardId)
  return slotAt(
    order.filter((id) => id !== cardId),
    index,
  )
}

export function isSameSlot(a: Slot, b: Slot): boolean {
  return a.above === b.above && a.below === b.below
}

/**
 * The position for a slot among a column's cards as they are now (in order, the moving card left
 * out): right after the card above; if that has gone, right before the card below; if both have, at
 * the end it was dropped at.
 */
export function positionFor(
  others: readonly { readonly id: string; readonly position: number }[],
  { above, below }: Slot,
): number {
  const at = (index: number): number | null => others[index]?.position ?? null
  const aboveIndex = others.findIndex((card) => card.id === above)
  if (aboveIndex !== -1) return positionBetween(at(aboveIndex), at(aboveIndex + 1))
  const belowIndex = others.findIndex((card) => card.id === below)
  if (belowIndex !== -1) return positionBetween(at(belowIndex - 1), at(belowIndex))
  if (above === null) return positionBetween(null, at(0))
  return positionBetween(at(others.length - 1), null)
}
