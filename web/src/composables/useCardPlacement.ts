// Puts a card at a position from the board itself (a drop, or Move up and down): the board store's
// move, and what to say when it fails.
import { useBoardStore, type BoardCard } from '@/stores/board'

export interface Placement {
  readonly columnId: string
  readonly position: number
  /** The version the card had when the user took hold of it, if others have placed it since. */
  readonly version?: number
}

export interface CardPlacement {
  /** Resolves to the sentence for the user when the card did not end up there, else to null. */
  place: (card: Pick<BoardCard, 'id' | 'title'>, placement: Placement) => Promise<string | null>
}

export function useCardPlacement(): CardPlacement {
  const board = useBoardStore()

  async function place(
    card: Pick<BoardCard, 'id' | 'title'>,
    { columnId, position, version }: Placement,
  ): Promise<string | null> {
    const result = await board.moveCard(card.id, columnId, {
      position,
      ...(version !== undefined && { version }),
    })
    if (result.status !== 'failed') return null
    const { current, message } = result
    // Only the answer was lost: the card is where it was put.
    if (current?.column_id === columnId && current.position === position) return null
    const where = current ? ' The card is shown where the server has it.' : ''
    return `Could not move “${card.title}”. ${message}${where}`
  }

  return { place }
}
