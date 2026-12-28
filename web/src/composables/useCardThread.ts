// The card sheet's side of comments: while a card is shown, failures are said next to it, and what
// is typed about it counts as unsaved.
import { computed, onScopeDispose, watch, type ComputedRef } from 'vue'
import { useCommentsStore } from '@/stores/comments'

export interface CardThread {
  /** Whether closing would lose typed text. */
  readonly isDirty: ComputedRef<boolean>
  /** Why a comment or an edit is still in its box, or null. */
  readonly problem: ComputedRef<string | null>
  discard: () => void
}

/** `cardId` is the card whose comments are shown, or null. */
export function useCardThread(cardId: () => string | null): CardThread {
  const comments = useCommentsStore()
  let release: (() => void) | null = null

  watch(
    cardId,
    (id) => {
      release?.()
      release = id === null ? null : comments.hold(id)
    },
    { immediate: true },
  )
  onScopeDispose(() => release?.())

  return {
    isDirty: computed(() => {
      const id = cardId()
      return id !== null && comments.isDirty(id)
    }),
    problem: computed(() => {
      const id = cardId()
      if (id === null) return null
      const { error, edits } = comments.box(id)
      return error ?? [...edits.values()].find((edit) => edit.error)?.error ?? null
    }),
    discard(): void {
      const id = cardId()
      if (id !== null) comments.discard(id)
    },
  }
}
