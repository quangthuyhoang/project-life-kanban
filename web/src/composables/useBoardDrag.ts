// Dragging cards on a board: which may be picked up and where they may go, the lists held still
// while one is held, and what a drop writes. Columns hand their SortableJS events to it.
import {
  computed,
  onMounted,
  onScopeDispose,
  ref,
  shallowRef,
  type ComputedRef,
  type Ref,
} from 'vue'
import { storeToRefs } from 'pinia'
import type { DraggableEvent } from 'vue-draggable-plus'
import { useCardPlacement } from '@/composables/useCardPlacement'
import { useFrozenWhilePressed } from '@/composables/useFrozenWhilePressed'
import { isSameSlot, positionFor, slotOf, type Slot } from '@/lib/boardDrop'
import { canMoveCard } from '@/lib/permissions'
import { useBoardStore, type BoardCard, type BoardColumn } from '@/stores/board'
import { useFailuresStore } from '@/stores/failures'
import type { MemberRole } from '@/api/types'

/** From Tailwind's `md`, where the columns sit side by side and a card may cross them. */
const WIDE_QUERY = '(min-width: 48rem)'

/** Marks the copy of the card that follows the finger. */
export const DRAG_GHOST_CLASS = 'board-drag-ghost'

interface Options {
  readonly role: () => MemberRole | null
  /** Why changes are off, or null. */
  readonly blockedReason: () => string | null
  readonly columns: () => readonly BoardColumn[]
}

/** The card under the finger or mouse, and the board as it was when it was taken. */
interface Held {
  readonly card: BoardCard
  readonly columnId: string
  readonly lists: ReadonlyMap<string, readonly BoardCard[]>
  /** Where the card's element was, to put it back: the lists are redrawn from the store. */
  readonly item: HTMLElement
  readonly parent: Node
  readonly next: Node | null
}

export interface BoardDrag {
  /** A column's cards to show: held still from the press on a list until it ends. */
  cardsFor: (columnId: string) => readonly BoardCard[]
  /** The card picked up by a long press, or being dragged. */
  readonly liftedId: ComputedRef<string | null>
  /** The column the dragged card came from, once it has started to move. */
  readonly draggingFrom: ComputedRef<string | null>
  /** Whether cards may be dragged into other columns (from `md` up). */
  readonly isWide: Ref<boolean>
  /** Why the dragged card can go to no other column, when that is simple to say. */
  readonly refusal: ComputedRef<string | null>
  /** For a polite live region. */
  readonly announcement: Ref<string>
  isDraggable: (card: BoardCard, column: BoardColumn) => boolean
  canReorder: (column: BoardColumn) => boolean
  /** Whether the dragged card may be put into this column. */
  accepts: (column: BoardColumn) => boolean
  onChoose: (event: DraggableEvent) => void
  onStart: () => void
  onEnd: (event: DraggableEvent) => void
  onUnchoose: () => void
  onPointerDown: (event: PointerEvent) => void
  /** Swallows the click that a drag or a long press ends with. */
  onClickCapture: (event: MouseEvent) => void
  onContextMenu: (event: Event) => void
  /** A column went away, taking its list with it. */
  onColumnGone: (columnId: string) => void
}

export function useBoardDrag({ role, blockedReason, columns }: Options): BoardDrag {
  const board = useBoardStore()
  const failures = useFailuresStore()
  const { cardsByColumn } = storeToRefs(board)
  const { place } = useCardPlacement()

  const frozen = useFrozenWhilePressed(() => cardsByColumn.value)
  const held = shallowRef<Held | null>(null)
  const isDragging = ref(false)
  const isTouchLift = ref(false)
  const announcement = ref('')
  let pointerType = ''
  let isClickSuppressed = false

  const query = typeof window.matchMedia === 'function' ? window.matchMedia(WIDE_QUERY) : null
  const isWide = ref(query?.matches ?? false)
  const onWidth = (): void => {
    isWide.value = query?.matches ?? false
  }
  query?.addEventListener?.('change', onWidth)

  // Once a card is lifted the finger moves it, not the page. Listening from the start, and not from
  // the lift, is what makes iOS honor it.
  function onTouchMove(event: TouchEvent): void {
    if ((isTouchLift.value || isDragging.value) && event.cancelable) event.preventDefault()
  }
  onMounted(() => window.addEventListener('touchmove', onTouchMove, { passive: false }))
  onScopeDispose(() => {
    window.removeEventListener('touchmove', onTouchMove)
    query?.removeEventListener?.('change', onWidth)
  })

  const categoryOf = (columnId: string): BoardColumn['category'] | undefined =>
    columns().find((column) => column.id === columnId)?.category

  /** Whether the role and screen let a card in `from` be put in `to`. */
  function isAllowed(from: string, to: string): boolean {
    const source = categoryOf(from)
    const target = categoryOf(to)
    if (blockedReason() !== null || source === undefined || target === undefined) return false
    if (from !== to && !isWide.value) return false
    return canMoveCard(role(), source, target)
  }

  function isDraggable(card: BoardCard, column: BoardColumn): boolean {
    return !card.isPending && columns().some((target) => isAllowed(column.id, target.id))
  }

  function release(): void {
    frozen.release()
    held.value = null
    isDragging.value = false
    isTouchLift.value = false
  }

  /** Undoes SortableJS's own moving of the element, so that only Vue places it. */
  function putBack({ item, parent, next }: Held): void {
    if (item.parentNode === parent && item.nextSibling === next) return
    parent.insertBefore(item, next?.parentNode === parent ? next : null)
  }

  function cardIdsIn(lists: ReadonlyMap<string, readonly BoardCard[]>, columnId: string): string[] {
    return (lists.get(columnId) ?? []).map((card) => card.id)
  }

  /** Why the drop can't be written after all: things may have changed while the card was held. */
  function refusedBecause(card: BoardCard, from: string, to: string): string | null {
    const reason = blockedReason()
    if (reason !== null) return `Changes paused: ${reason}.`
    if (categoryOf(to) === undefined) return 'That column is no longer part of this project.'
    if (isAllowed(card.column_id, to)) return null
    return card.column_id === from
      ? 'You are not allowed to move it there now.'
      : 'It was moved to another column while you held it.'
  }

  async function drop(taken: Held, to: string, slot: Slot): Promise<void> {
    const { id, title, column_id: from } = taken.card
    const loaded = board.state
    if (loaded.status !== 'ready') return
    const projectId = loaded.project.id
    const report = (message: string): void => {
      failures.report({ kind: 'card', projectId, cardId: id, message })
    }
    const card = board.findCard(id)
    if (!card) return report(`“${title}” is no longer on this board, so it was not moved.`)
    const refused = refusedBecause(card, from, to)
    if (refused !== null) return report(`Could not move “${title}”. ${refused}`)

    const live = cardsByColumn.value.get(to) ?? []
    // Already there, e.g. someone else did the same while it was held.
    const order = live.map((other) => other.id)
    if (card.column_id === to && isSameSlot(slotOf(order, id), slot)) return
    const others = live.filter((other) => other.id !== id)
    const position = positionFor(others, slot)
    // Placed by someone else since it was taken: sent on the version the user saw, so the server
    // refuses and says so instead of the drop replacing theirs unseen.
    const isMovedMeanwhile = card.column_id !== from || card.position !== taken.card.position
    const sent = place(
      { id, title },
      { columnId: to, position, ...(isMovedMeanwhile && { version: taken.card.version }) },
    )
    const shown = (cardsByColumn.value.get(to) ?? []).map((other) => other.id)
    const name = columns().find((column) => column.id === to)?.name ?? ''
    const spot = `position ${shown.indexOf(id) + 1} of ${shown.length} in ${name}`
    announcement.value = `“${title}” moved to ${spot}.`
    const failed = await sent
    if (failed === null) return
    announcement.value = ''
    report(failed)
  }

  return {
    // A drag keeps its own copy, should the press's end be heard before the drop's.
    cardsFor: (columnId) => (held.value?.lists ?? frozen.shown.value).get(columnId) ?? [],
    liftedId: computed(() =>
      held.value && (isDragging.value || isTouchLift.value) ? held.value.card.id : null,
    ),
    draggingFrom: computed(() => (isDragging.value ? (held.value?.columnId ?? null) : null)),
    isWide,
    refusal: computed(() => {
      const taken = held.value
      if (!taken || !isDragging.value || !isWide.value) return null
      if (categoryOf(taken.columnId) !== 'pending_approval') return null
      const isStuck = !columns().some(
        (column) => column.id !== taken.columnId && isAllowed(taken.columnId, column.id),
      )
      return isStuck ? 'Only an approver or owner can move a card out of Pending approval.' : null
    }),
    announcement,
    isDraggable,
    canReorder: (column) => blockedReason() === null && isAllowed(column.id, column.id),
    accepts: (column) => held.value !== null && isAllowed(held.value.columnId, column.id),
    onChoose(event): void {
      const { item, from } = event
      // Without pointer events (iOS), SortableJS also takes the `mousedown` that follows a tap for
      // a press: the finger has already gone, and holding it would swallow the tap's click.
      const pressed: unknown = Reflect.get(event, 'originalEvent')
      if (pointerType === 'touch' && pressed instanceof Event && pressed.type === 'mousedown')
        return
      const columnId = from.dataset.columnId
      const cardId = item.dataset.cardId
      if (columnId === undefined || cardId === undefined) return
      // As it was pressed, not as the store has it by now: that is what the user took hold of.
      const lists = frozen.shown.value
      const card = lists.get(columnId)?.find((other) => other.id === cardId)
      if (!card) return
      held.value = { card, columnId, lists, item, parent: from, next: item.nextSibling }
      // A mouse is "chosen" as soon as it is pressed, which may only be a click.
      isTouchLift.value = pointerType === 'touch'
      if (isTouchLift.value) isClickSuppressed = true
    },
    onStart(): void {
      isDragging.value = true
      isClickSuppressed = true
      announcement.value = ''
    },
    onEnd(event): void {
      const taken = held.value
      // Only a drag that really started moves anything, whatever SortableJS reports.
      if (!taken || !isDragging.value) return
      const { id } = taken.card
      const to = event.to.dataset.columnId
      // The cards it lies between now, read before the element is put back.
      const order = Array.from(event.to.children, (li) => li.getAttribute('data-card-id'))
      const slot = slotOf(
        order.filter((other) => other !== null),
        id,
      )
      const isListed = order.includes(id)
      putBack(taken)
      // A gesture the system took away (a call, an edge swipe) is not a drop.
      const original: unknown = Reflect.get(event, 'originalEvent')
      const isCancelled = original instanceof Event && /cancel$/.test(original.type)
      release()
      if (isCancelled || to === undefined || !isListed) return
      const before = slotOf(cardIdsIn(taken.lists, taken.columnId), id)
      if (to === taken.columnId && isSameSlot(slot, before)) return
      drop(taken, to, slot).catch(() => undefined)
    },
    onUnchoose(): void {
      const taken = held.value
      // `onEnd` follows at once when the card was moved, and needs what was held.
      setTimeout(() => {
        if (held.value !== taken || !taken) return
        putBack(taken)
        release()
      })
    },
    onPointerDown(event): void {
      // A new press: whatever an earlier one left behind is over.
      if (event.isPrimary && !isDragging.value) release()
      frozen.press()
      pointerType = event.pointerType
      isClickSuppressed = false
    },
    onClickCapture(event): void {
      // A click from the keyboard has no detail, and is always meant.
      if (!isClickSuppressed || event.detail === 0) return
      isClickSuppressed = false
      event.preventDefault()
      event.stopPropagation()
    },
    // A long press would otherwise open the browser's own menu; a right click still does.
    onContextMenu(event): void {
      if (pointerType === 'touch') event.preventDefault()
      // The browser's menu takes the button's release with it.
      else release()
    },
    onColumnGone(columnId): void {
      // Nothing chosen yet: the press may have been on this list.
      if (held.value === null) return frozen.release()
      if (held.value.columnId !== columnId) return
      release()
      // SortableJS leaves it on the page when its list is torn down mid-drag.
      document.querySelectorAll(`body > .${DRAG_GHOST_CLASS}`).forEach((ghost) => ghost.remove())
    },
  }
}
