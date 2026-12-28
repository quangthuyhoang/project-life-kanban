// One board column's list as a SortableJS list: its options, which cards are locked, and how the
// column looks while a card is dragged. composables/useBoardDrag.ts decides what a drag does.
import { computed, onBeforeUnmount, type ComputedRef, type Ref } from 'vue'
import { useDraggable } from 'vue-draggable-plus'
import { DRAG_GHOST_CLASS, type BoardDrag } from '@/composables/useBoardDrag'
import { DRAG_OPTIONS } from '@/lib/dragOptions'
import type { BoardCard, BoardColumn } from '@/stores/board'

/** How long a finger rests on a card before it is picked up. */
const LONG_PRESS_MS = 275

interface Source {
  readonly column: BoardColumn
  readonly cards: readonly BoardCard[]
  readonly drag?: BoardDrag
}

export interface ColumnDrag {
  /** Ids of the cards that may not be picked up. */
  readonly locked: ComputedRef<ReadonlySet<string>>
  readonly isDragging: ComputedRef<boolean>
  /** Visibly not somewhere the dragged card can go. */
  readonly isRefusing: ComputedRef<boolean>
}

/** Pass the component's props, so that changes to them are followed. */
export function useColumnDrag(list: Readonly<Ref<HTMLElement | null>>, source: Source): ColumnDrag {
  // Cards that may not be picked up. One function per render, not a watcher per card.
  const locked = computed(() => {
    const { drag, column, cards } = source
    if (!drag) return new Set<string>()
    return new Set(cards.filter((card) => !drag.isDraggable(card, column)).map((card) => card.id))
  })

  const isDragging = computed(
    () => source.drag !== undefined && source.drag.draggingFrom.value !== null,
  )
  const isRefusing = computed(() => {
    const { drag, column } = source
    if (!drag || !drag.isWide.value || !isDragging.value) return false
    return drag.draggingFrom.value !== column.id && !drag.accepts(column)
  })

  // No list model: SortableJS's moving of elements is undone on drop, and Vue redraws from the store.
  if (source.drag) {
    const drag = source.drag
    useDraggable(
      list,
      computed(() => ({
        ...DRAG_OPTIONS,
        delay: LONG_PRESS_MS,
        // A mouse has to travel this far, so that a click still opens the card.
        fallbackTolerance: 5,
        // Inside the list, iOS would clip the card under the finger at the column's edges.
        fallbackOnBody: true,
        fallbackClass: DRAG_GHOST_CLASS,
        group: { name: 'board-cards', pull: true, put: () => drag.accepts(source.column) },
        sort: drag.canReorder(source.column),
        filter: '[data-locked]',
        preventOnFilter: false,
        scroll: true,
        forceAutoScrollFallback: true,
        scrollSensitivity: 60,
        scrollSpeed: 12,
        bubbleScroll: true,
        onChoose: drag.onChoose,
        onStart: drag.onStart,
        onEnd: drag.onEnd,
        onUnchoose: drag.onUnchoose,
      })),
    )
    onBeforeUnmount(() => drag.onColumnGone(source.column.id))
  }

  return { locked, isDragging, isRefusing }
}
