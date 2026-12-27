<script setup lang="ts">
// The card sheet on the Today screen, opened by `?card=<id>` so Back closes it and the list keeps
// its place. The board store supplies the card's columns and the user's role.
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import CardSheet from '@/components/CardSheet.vue'
import UnsavedNotice from '@/components/UnsavedNotice.vue'
import { useCardSheet } from '@/composables/useCardSheet'
import { useRefreshOnResume } from '@/composables/useRefreshOnResume'
import { useTimezone } from '@/composables/useTimezone'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore, type Unsaved } from '@/stores/board'

const props = defineProps<{
  /** The project of a card on the list, or null for any other card. */
  projectOf: (cardId: string) => string | null
  pausedReason: string | null
}>()
/** The list may be out of date: something was saved here. */
const emit = defineEmits<{ changed: [] }>()

interface Opened {
  readonly cardId: string
  /** Empty when the card can't be found; the sheet then says so. */
  readonly projectId: string
}

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const board = useBoardStore()
const { state, unsaved } = storeToRefs(board)
const timezone = useTimezone()

const cardId = computed(() => {
  const { card } = route.query
  return typeof card === 'string' && card !== '' ? card : null
})
// Kept while the sheet is open, even if its card leaves the list.
const opened = shallowRef<Opened | null>(null)

async function resolve(id: string): Promise<void> {
  let projectId = props.projectOf(id)
  if (projectId === null) {
    // A link to a card that isn't listed. A failed read is shown by the sheet, with Retry.
    const card = await board.readCard(id).catch(() => null)
    projectId = card?.project_id ?? ''
  }
  if (cardId.value === id) opened.value = { cardId: id, projectId }
}

const current = computed(() => (opened.value?.cardId === cardId.value ? opened.value : null))
const projectId = computed(() => current.value?.projectId ?? '')

const sheet = useCardSheet({
  projectId: () => projectId.value,
  cardId: () => current.value?.cardId ?? null,
  addingColumnId: () => null,
  timeZone: () => timezone.value,
})
const { detail, problem, notice, isSaving, isDirty, newTitle, addProblems, boardProblem } = sheet
const cardSheet = useTemplateRef<InstanceType<typeof CardSheet>>('cardSheet')

watch(
  cardId,
  (id, previous) => {
    if (id !== null) resolve(id).catch(() => undefined)
    // Closing: a save may still be on its way.
    else if (previous) {
      board
        .settled(previous)
        .then(() => emit('changed'))
        .catch(() => undefined)
    }
  },
  { immediate: true },
)
watch(notice, (text) => {
  if (text !== '') emit('changed')
})

function loadBoard(): Promise<boolean> {
  return projectId.value === '' ? Promise.resolve(true) : board.load(projectId.value)
}
watch(projectId, () => loadBoard().catch(() => undefined), { immediate: true })
useRefreshOnResume(() => (cardId.value === null ? Promise.resolve(true) : loadBoard()))

const shownBoard = computed(() => {
  const loaded = state.value
  return loaded.status === 'ready' && loaded.project.id === projectId.value ? loaded : null
})
const columns = computed(() => shownBoard.value?.columns ?? [])
const blockedReason = computed(
  () =>
    props.pausedReason ??
    (shownBoard.value && shownBoard.value.project.archived_at !== null
      ? 'this project is archived'
      : null),
)
// The card waits for the board's columns and role. A board that has since gone leaves the card as
// it was, read-only, so that typed text can still be copied.
const sheetDetail = computed(() => {
  if (detail.value.status !== 'ready') return detail.value
  if (state.value.status === 'error') return { status: 'error' as const }
  if (state.value.status === 'not-found') return detail.value
  return shownBoard.value ? detail.value : { status: 'loading' as const }
})
const openColumnId = computed(() => {
  if (detail.value.status !== 'ready') return null
  return board.findCard(detail.value.card.id)?.column_id ?? detail.value.card.column_id
})

function retry(): void {
  if (state.value.status === 'error') board.retry(projectId.value).catch(() => undefined)
  if (cardId.value !== null && projectId.value === '') resolve(cardId.value).catch(() => undefined)
  sheet.retry()
}

// Going back takes a moment: a second tap meanwhile must not go back twice.
let isClosing = false
watch(cardId, () => (isClosing = false))

function close(): void {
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
  get: () => cardId.value !== null,
  set: (value) => {
    if (!value) close()
  },
})

// Back, or leaving the screen, is one more way of closing the sheet.
function mayNavigate(): boolean {
  if (!isOpen.value || !auth.isSignedIn) return true
  const isAllowed = cardSheet.value?.requestClose() ?? true
  if (!isAllowed) isClosing = false
  return isAllowed
}
onBeforeRouteUpdate((to, from) => (to.query.card === from.query.card ? true : mayNavigate()))
onBeforeRouteLeave(mayNavigate)

function openUnsaved({ card }: Unsaved): void {
  router.push({ query: { ...route.query, card: card.id } }).catch(() => undefined)
}
</script>

<template>
  <UnsavedNotice
    v-for="entry in unsaved"
    :key="entry.card.id"
    :entry="entry"
    @open="openUnsaved(entry)"
    @dismiss="board.dropUnsaved(entry.card.id)"
  />
  <div v-if="boardProblem" role="alert" class="mt-2 flex items-start justify-between gap-2">
    <p class="min-w-0 wrap-anywhere">{{ boardProblem }}</p>
    <button type="button" class="min-h-11 shrink-0 underline" @click="boardProblem = ''">
      Dismiss
    </button>
  </div>
  <CardSheet
    ref="cardSheet"
    v-model:open="isOpen"
    v-model:new-title="newTitle"
    :adding-to="null"
    :detail="sheetDetail"
    :columns="columns"
    :column-id="openColumnId"
    :role="shownBoard?.role ?? null"
    :paused-reason="blockedReason"
    :problem="problem"
    :notice="notice"
    :is-saving="isSaving"
    :is-dirty="isDirty"
    :add-problems="addProblems"
    :is-access-lost="state.status === 'not-found'"
    @update:draft="sheet.setDraft"
    @save="sheet.save"
    @move="sheet.move"
    @complete="sheet.complete"
    @retry="retry"
    @discard="sheet.discard"
  />
</template>
