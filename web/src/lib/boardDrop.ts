// Where a card dropped on a list goes (a board column, or Today): named by the cards it was dropped
// between, so that a list which changes while the card is held can't put it somewhere else.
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
 * Where a slot is among the cards as they are now (the moving card left out): right after the card
 * above; if that has gone, right before the card below; if both have, at the end it was dropped at.
 */
function indexFor(others: readonly string[], { above, below }: Slot): number {
  const aboveIndex = above === null ? -1 : others.indexOf(above)
  if (aboveIndex !== -1) return aboveIndex + 1
  const belowIndex = below === null ? -1 : others.indexOf(below)
  if (belowIndex !== -1) return belowIndex
  return above === null ? 0 : others.length
}

/** The order with the card moved into the slot. */
export function putInSlot(order: readonly string[], cardId: string, slot: Slot): string[] {
  const others = order.filter((id) => id !== cardId)
  const index = indexFor(others, slot)
  return [...others.slice(0, index), cardId, ...others.slice(index)]
}

/** The position for a slot among a column's cards, in order, the moving card left out. */
export function positionFor(
  others: readonly { readonly id: string; readonly position: number }[],
  slot: Slot,
): number {
  const index = indexFor(
    others.map((card) => card.id),
    slot,
  )
  return positionBetween(others[index - 1]?.position ?? null, others[index]?.position ?? null)
}
