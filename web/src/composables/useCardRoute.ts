// The card sheet's place in the route, for every screen that opens it: `?card=<id>` opens a card,
// and Back, or leaving the screen, is one more way of closing the sheet, which may refuse.
import { computed, watch, type ComputedRef, type WritableComputedRef } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

interface Target {
  /** The sheet, which asks or goes back a step when it can't close yet. */
  readonly sheet: () => { requestClose: () => boolean } | null
  /** Set while the sheet shows a form for a new card, which has no entry in the history. */
  readonly isAdding?: () => boolean
  readonly stopAdding?: () => void
}

export interface CardRoute {
  readonly cardId: ComputedRef<string | null>
  /** Whether the sheet is open; setting it to false closes it. */
  readonly isOpen: WritableComputedRef<boolean>
  openCard: (cardId: string) => void
}

export function useCardRoute({ sheet, isAdding, stopAdding }: Target): CardRoute {
  const route = useRoute()
  const router = useRouter()
  const auth = useAuthStore()

  const cardId = computed(() => {
    const { card } = route.query
    return typeof card === 'string' && card !== '' ? card : null
  })

  // Going back takes a moment: a second tap meanwhile must not go back twice and leave the screen.
  let isClosing = false
  watch(cardId, () => (isClosing = false))

  function close(): void {
    if (isAdding?.()) {
      stopAdding?.()
      return
    }
    if (isClosing) return
    isClosing = true
    const query = { ...route.query }
    delete query.card
    const closed = router.resolve({ query }).fullPath
    // Step back over the entry that opening added; a deep link has none to step over.
    if (router.options.history.state.back === closed) router.back()
    else router.replace({ query }).catch(() => undefined)
  }

  const isOpen = computed({
    get: () => cardId.value !== null || (isAdding?.() ?? false),
    set: (value) => {
      if (!value) close()
    },
  })

  function mayNavigate(): boolean {
    if (!isOpen.value || !auth.isSignedIn) return true
    const isAllowed = sheet()?.requestClose() ?? true
    // A refused step back leaves the sheet open, to be closed again later.
    if (!isAllowed) isClosing = false
    return isAllowed
  }
  // Another project's board is another screen, even with the same card in the query.
  onBeforeRouteUpdate((to, from) =>
    to.params.projectId === from.params.projectId && to.query.card === from.query.card
      ? true
      : mayNavigate(),
  )
  onBeforeRouteLeave(mayNavigate)

  function openCard(id: string): void {
    router.push({ query: { ...route.query, card: id } }).catch(() => undefined)
  }

  return { cardId, isOpen, openCard }
}
