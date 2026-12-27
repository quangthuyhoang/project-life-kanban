<script setup lang="ts">
// A project's board: snap-scrolled columns on phones, side by side from md up, and the card sheet.
// `?card=<id>` opens a card, so Back closes it and other screens can link straight to one.
import { computed, onMounted, ref, useId, useTemplateRef, watch } from 'vue'
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  RouterLink,
  useRoute,
  useRouter,
} from 'vue-router'
import { storeToRefs } from 'pinia'
import CardSheet from '@/components/CardSheet.vue'
import KanbanColumn from '@/components/KanbanColumn.vue'
import PausedNotice from '@/components/PausedNotice.vue'
import UnsavedNotice from '@/components/UnsavedNotice.vue'
import { useCardSheet } from '@/composables/useCardSheet'
import { useCurrentColumn } from '@/composables/useCurrentColumn'
import { useNow } from '@/composables/useNow'
import { usePausedReason } from '@/composables/usePausedReason'
import { useRefreshOnResume } from '@/composables/useRefreshOnResume'
import { useTimezone } from '@/composables/useTimezone'
import { roleAllows } from '@/lib/permissions'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore, type Unsaved } from '@/stores/board'
import { useMeStore } from '@/stores/me'
import { useProjectAdminStore } from '@/stores/projectAdmin'
import BoardSettings from '@/views/BoardSettings.vue'

const props = defineProps<{ projectId: string }>()

const me = useMeStore()
const board = useBoardStore()
const { state, cardsByColumn, savingIds, unsaved } = storeToRefs(board)
// The project and columns as shown: with the owner's changes still on their way.
const { project, columns, isSaving: isSavingSettings } = storeToRefs(useProjectAdminStore())
const pausedReason = usePausedReason()
const timezone = useTimezone()
const now = useNow()

const scroller = useTemplateRef<HTMLElement>('scroller')
const tabs = useTemplateRef<HTMLElement>('tabs')
const { currentIndex, scrollToColumn, onScroll, onUserScroll } = useCurrentColumn(scroller)

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const pausedNoticeId = useId()
const role = computed(() => (state.value.status === 'ready' ? state.value.role : null))
// An archived project is read-only, and says so the way paused changes do.
const blockedReason = computed(
  () =>
    pausedReason.value ??
    (project.value && project.value.archived_at !== null ? 'this project is archived' : null),
)

const cardId = computed(() => {
  const { card } = route.query
  return typeof card === 'string' && card !== '' ? card : null
})
const addingColumnId = ref<string | null>(null)
const addingTo = computed(
  () => columns.value.find((column) => column.id === addingColumnId.value) ?? null,
)
const sheet = useCardSheet({
  projectId: () => props.projectId,
  cardId: () => cardId.value,
  addingColumnId: () => addingColumnId.value,
  timeZone: () => timezone.value,
})
const { detail, problem, notice, isSaving, isDirty, newTitle, addProblems, boardProblem } = sheet
const cardSheet = useTemplateRef<InstanceType<typeof CardSheet>>('cardSheet')

// The card waits for the board's columns and role before it shows. A board that has since gone
// leaves the card as it was, read-only, so that typed text can still be copied.
const sheetDetail = computed(() => {
  if (detail.value.status !== 'ready') return detail.value
  if (state.value.status === 'loading') return { status: 'loading' as const }
  if (state.value.status === 'error') return { status: 'error' as const }
  return detail.value
})
const openColumnId = computed(() => {
  if (detail.value.status !== 'ready') return null
  return board.findCard(detail.value.card.id)?.column_id ?? detail.value.card.column_id
})

function openCard(id: string): void {
  router.push({ query: { ...route.query, card: id } }).catch(() => undefined)
}

// Going back takes a moment: a second tap meanwhile must not go back twice and leave the board.
let isClosing = false
watch(cardId, () => (isClosing = false))

function closeSheet(): void {
  if (addingColumnId.value !== null) {
    addingColumnId.value = null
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

const isSheetOpen = computed({
  get: () => cardId.value !== null || addingColumnId.value !== null,
  set: (isOpen) => {
    if (!isOpen) closeSheet()
  },
})

function retrySheet(): void {
  if (state.value.status === 'error') board.retry(props.projectId).catch(() => undefined)
  sheet.retry()
}

function openUnsaved({ projectId, card }: Unsaved): void {
  router.push({ path: `/projects/${projectId}`, query: { card: card.id } }).catch(() => undefined)
}

// Back, or leaving the board, is one more way of closing the sheet.
function mayNavigate(): boolean {
  if (!isSheetOpen.value || !auth.isSignedIn) return true
  const isAllowed = cardSheet.value?.requestClose() ?? true
  // A refused step back leaves the sheet open, to be closed again later.
  if (!isAllowed) isClosing = false
  return isAllowed
}
onBeforeRouteUpdate((to, from) =>
  to.params.projectId === from.params.projectId && to.query.card === from.query.card
    ? true
    : mayNavigate(),
)
onBeforeRouteLeave(mayNavigate)

function loadBoard(): void {
  board.load(props.projectId).catch(() => undefined)
}

// Immediate, so the store drops another board's data before the first render.
watch(() => props.projectId, loadBoard, { immediate: true })
watch(
  () => props.projectId,
  () => {
    addingColumnId.value = null
    boardProblem.value = ''
  },
)
useRefreshOnResume(() => board.load(props.projectId))

// Keep the current button visible when the row of buttons is wider than the screen.
watch(currentIndex, (index) => {
  const row = tabs.value
  const button = row?.children[index]
  if (!row || !(button instanceof HTMLElement)) return
  row.scrollLeft = button.offsetLeft - (row.clientWidth - button.offsetWidth) / 2
})

onMounted(() => {
  me.load().catch(() => undefined)
})
</script>

<template>
  <RouterLink
    to="/projects"
    class="-mt-2 inline-flex min-h-11 shrink-0 self-start items-center gap-1 text-accent underline dark:text-accent-dark"
  >
    <span aria-hidden="true">←</span> Projects
  </RouterLink>

  <h1
    v-if="state.status === 'ready' && project"
    class="flex items-center gap-2 text-2xl font-semibold"
  >
    <span
      aria-hidden="true"
      class="size-3 shrink-0 rounded-full"
      :style="{ backgroundColor: project.color }"
    ></span>
    <span v-if="project.icon" aria-hidden="true" class="shrink-0">{{ project.icon }}</span>
    <span class="min-w-0 wrap-anywhere">{{ project.name }}</span>
  </h1>
  <h1 v-else-if="state.status === 'not-found'" class="text-2xl font-semibold">Board not found</h1>
  <h1 v-else class="text-2xl font-semibold">Board</h1>
  <PausedNotice :id="pausedNoticeId" :reason="pausedReason" />
  <BoardSettings :project-id="projectId" :paused-notice-id="pausedNoticeId" />
  <p v-if="savingIds.size || isSavingSettings" role="status" class="mt-1 text-sm">
    Saving changes…
  </p>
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

  <!--
    The minimum keeps the card lists usable when the heading and banner leave little room: `main`
    then scrolls to make up the difference. 18rem is the column buttons, a two-line column heading
    and about two cards.
  -->
  <div class="mt-4 tall:flex tall:min-h-72 tall:flex-1 tall:flex-col">
    <p v-if="state.status === 'loading'" role="status">Loading board…</p>
    <div v-else-if="state.status === 'error'" role="alert" class="flex flex-col items-start gap-3">
      <p>Error: {{ state.error }}</p>
      <button
        type="button"
        class="min-h-11 rounded-lg border border-current px-4"
        @click="board.retry(projectId)"
      >
        Retry
      </button>
    </div>
    <p v-else-if="state.status === 'not-found'">
      It may have been removed, or you may not have access to it.
    </p>
    <p v-else-if="columns.length === 0">No columns yet.</p>
    <template v-else>
      <nav aria-label="Columns" class="shrink-0 md:hidden">
        <div ref="tabs" class="relative flex gap-1 overflow-x-auto">
          <button
            v-for="(column, index) in columns"
            :key="column.id"
            type="button"
            class="min-h-11 min-w-11 shrink-0 border-b-2 px-3 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2"
            :class="
              index === currentIndex
                ? 'border-current font-semibold text-accent dark:text-accent-dark'
                : 'border-transparent text-neutral-700 dark:text-neutral-300'
            "
            :aria-current="index === currentIndex ? 'true' : undefined"
            @click="scrollToColumn(index)"
          >
            {{ column.name }}
          </button>
        </div>
      </nav>
      <!-- Columns are the only children: useCurrentColumn measures them. -->
      <div
        ref="scroller"
        class="relative mt-2 flex snap-x snap-mandatory items-start gap-3 overflow-x-auto pb-2 md:mt-0 md:snap-none tall:min-h-0 tall:flex-1 tall:items-stretch"
        @scroll.passive="onScroll"
        @pointerdown.passive="onUserScroll"
        @wheel.passive="onUserScroll"
        @keydown="onUserScroll"
      >
        <KanbanColumn
          v-for="column in columns"
          :key="column.id"
          :column="column"
          :cards="cardsByColumn.get(column.id) ?? []"
          :timezone="timezone"
          :now="now"
          :can-add="roleAllows(role, 'create_card')"
          :paused-notice-id="blockedReason ? pausedNoticeId : null"
          :saving-ids="savingIds"
          @open="openCard"
          @add="addingColumnId = $event"
        />
      </div>
    </template>
  </div>

  <CardSheet
    ref="cardSheet"
    v-model:open="isSheetOpen"
    v-model:new-title="newTitle"
    :adding-to="addingTo"
    :detail="sheetDetail"
    :columns="columns"
    :column-id="openColumnId"
    :role="role"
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
    @add="sheet.add"
    @retry="retrySheet"
    @discard="sheet.discard"
  />
</template>
