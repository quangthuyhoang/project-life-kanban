<script setup lang="ts">
// Today screen: the ordered list, which is reordered, swiped and opened here, and the week's
// progress.
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  useTemplateRef,
  watch,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import { VueDraggable } from 'vue-draggable-plus'
import PausedNotice from '@/components/PausedNotice.vue'
import StaleNotice from '@/components/StaleNotice.vue'
import TodayActivity from '@/components/TodayActivity.vue'
import TodayCardSheet from '@/components/TodayCardSheet.vue'
import TodayItem from '@/components/TodayItem.vue'
import TodayProgress from '@/components/TodayProgress.vue'
import UndoToast from '@/components/UndoToast.vue'
import { useFrozenWhilePressed } from '@/composables/useFrozenWhilePressed'
import { useNow } from '@/composables/useNow'
import { usePausedReason } from '@/composables/usePausedReason'
import { useRefreshOnResume } from '@/composables/useRefreshOnResume'
import { useTimezone } from '@/composables/useTimezone'
import { useTodayRealtime } from '@/composables/useTodayRealtime'
import { dayKey, formatDay } from '@/lib/dates'
import { DRAG_OPTIONS } from '@/lib/dragOptions'
import { readTodayDrop } from '@/lib/todayDrop'
import { isDone, type Rows } from '@/lib/todayList'
import { useMeStore } from '@/stores/me'
import { useFailuresStore } from '@/stores/failures'
import { useTodayStore } from '@/stores/today'

/** How long a finger rests on a row before it is picked up. */
const LONG_PRESS_MS = 350

const me = useMeStore()
const today = useTodayStore()
const failures = useFailuresStore()
const { state, items, savingIds, notice, progress } = storeToRefs(today)
const pausedReason = usePausedReason()
const timezone = useTimezone()
const now = useNow()
const route = useRoute()
const router = useRouter()

const pausedNoticeId = useId()
const toast = useTemplateRef<InstanceType<typeof UndoToast>>('toast')
const container = useTemplateRef<HTMLElement>('container')
const openMenu = ref<string | null>(null)
const announcement = ref('')
const liftedId = ref<string | null>(null)
// Only a drag that really started may say the order changed.
let isDragged = false
let pointerType = ''

// Under a finger or mouse button the list stays as it was: the drag library compares a row's place
// at the press with its place at the release, and a swipe acts on the row it started on.
const frozen = useFrozenWhilePressed(() => items.value)
const rows = frozen.shown
const doneCount = computed(() => items.value.filter(isDone).length)
const todayKey = computed(() => dayKey(now.value, timezone.value))
const heading = computed(() => formatDay(now.value, timezone.value))

function refresh(): Promise<boolean> {
  today.loadProgress().catch(() => undefined)
  today.loadRoles().catch(() => undefined)
  return today.load()
}

function reload(): void {
  resume.reload().catch(() => undefined)
}

// The channel first: see useLiveChannel.
useTodayRealtime(() => resume.reload())
const resume = useRefreshOnResume(refresh, { keepTrying: true })

onMounted(() => {
  reload()
  // Only the profile's timezone depends on this; the list never waits for it.
  me.load().catch(() => undefined)
  document.addEventListener('visibilitychange', onVisibilityChange)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
  // An old Undo must not be waiting when the screen is opened again.
  today.dismissNotice()
})

// An app left in the foreground past midnight gets no visibility event.
watch(todayKey, reload)

function projectOf(cardId: string): string | null {
  return items.value.find((row) => row.card_id === cardId)?.project_id ?? null
}

function open(cardId: string): void {
  router.push({ query: { ...route.query, card: cardId } }).catch(() => undefined)
}

function find(selector: string): HTMLElement | null {
  return container.value?.querySelector<HTMLElement>(selector) ?? null
}

/** A keyboard user's button may be gone with the change: take them to Undo, or to the row. */
async function keepFocus(cardId: string): Promise<void> {
  await nextTick()
  if (notice.value?.canUndo) toast.value?.focusUndo()
  else find(`[data-card-id="${cardId}"] [data-open]`)?.focus()
}

async function act(
  action: 'finish' | 'postpone',
  cardId: string,
  isFromKeyboard: boolean,
): Promise<void> {
  // The row under the finger may have left the list during the swipe.
  const gone = items.value.some((row) => row.card_id === cardId)
    ? undefined
    : rows.value.find((row) => row.card_id === cardId)
  if (gone) {
    failures.report({
      kind: 'card',
      projectId: gone.project_id,
      cardId,
      message: `“${gone.title}” left the list while you were swiping it, so nothing was done.`,
    })
  }
  const sending = today[action](cardId)
  if (isFromKeyboard) await keepFocus(cardId)
  await sending
}

async function undo(): Promise<void> {
  today.undo()
  await nextTick()
  // The toast's button is gone; don't leave the focus nowhere.
  if (document.activeElement === document.body) find('[data-open]')?.focus()
}

function announce(cardId: string, order: readonly string[]): void {
  const title = items.value.find((row) => row.card_id === cardId)?.title ?? ''
  const place = order.indexOf(cardId) + 1
  announcement.value = `“${title}” moved to position ${place} of ${order.length}.`
}

/**
 * A card moved in the list the user was looking at. That may not be the list as it is now (it is
 * held still under a finger): only this card is moved, to between the same two cards.
 */
function drop(cardId: string, seen: Rows, sorted: readonly string[]): Promise<void> {
  const result = readTodayDrop(cardId, seen, sorted, items.value)
  frozen.release()
  const projectId = seen.find((row) => row.card_id === cardId)?.project_id
  if (result.status === 'refused' && projectId !== undefined) {
    failures.report({ kind: 'card', projectId, cardId, message: result.message })
  }
  if (result.status !== 'move') return Promise.resolve()
  announce(cardId, result.order)
  return today.arrange(result.order, { cardId, slot: result.slot })
}

async function moveBy(cardId: string, step: -1 | 1): Promise<void> {
  const seen = rows.value
  const order = seen.map((row) => row.card_id)
  const from = order.indexOf(cardId)
  const to = from + step
  if (from === -1 || to < 0 || to >= order.length) return
  order.splice(from, 1)
  order.splice(to, 0, cardId)
  const saving = drop(cardId, seen, order)
  await nextTick()
  // Moving the row in the document drops the focus. At either end the button used is off.
  const direction = step === -1 ? 'up' : 'down'
  const other = step === -1 ? 'down' : 'up'
  const row = `[data-card-id="${cardId}"]`
  const button =
    find(`${row} [data-move="${direction}"]:enabled`) ?? find(`${row} [data-move="${other}"]`)
  button?.focus()
  await saving
}

function onSorted(sorted: Rows): void {
  const moved = liftedId.value
  if (!isDragged || moved === null) return
  const order = sorted.map((row) => row.card_id)
  drop(moved, rows.value, order).catch(() => undefined)
}

function onPointerDown(event: PointerEvent): void {
  pointerType = event.pointerType
  if (event.target instanceof Element && event.target.closest('ol')) frozen.press()
}

function onVisibilityChange(): void {
  if (document.hidden) frozen.release()
}

function onChoose(event: { readonly item: HTMLElement }): void {
  isDragged = false
  liftedId.value = event.item.dataset.cardId ?? null
}

function onStart(): void {
  isDragged = true
}

function onUnchoose(): void {
  // After the update that a drop sends, which still needs to know what was lifted.
  setTimeout(() => (liftedId.value = null))
}

/**
 * What the drag library must leave alone. A mouse drags by the handle only, so that clicking and
 * selecting stay as they were. Without pointer events (iOS) the library also takes the `mousedown`
 * that follows a tap for a press, which would swallow the tap's click.
 */
function isRefused(event: Event): boolean {
  const pointer = 'pointerType' in event ? event.pointerType : pointerType
  if (event.type === 'mousedown' && pointer === 'touch') return true
  if (pointer !== 'mouse') return false
  return !(event.target instanceof Element && event.target.closest('[data-handle]'))
}
</script>

<template>
  <h1 class="text-2xl font-semibold">Today</h1>
  <p class="mt-1 text-neutral-700 dark:text-neutral-300">
    <time :datetime="todayKey ?? undefined">{{ heading }}</time>
  </p>
  <PausedNotice :id="pausedNoticeId" :reason="pausedReason" />
  <StaleNotice
    v-if="state.status === 'ready'"
    :gave-up-at="resume.gaveUpAt.value"
    :loaded-at="today.loadedAt"
    :is-paused="pausedReason !== null"
    :time-zone="timezone"
  />

  <div ref="container" class="max-w-2xl">
    <TodayProgress
      v-if="state.status === 'ready'"
      :done="doneCount"
      :total="items.length"
      :projects="progress"
    />
    <TodayActivity />
    <UndoToast
      ref="toast"
      :notice="notice"
      :paused-reason="pausedReason"
      @undo="undo"
      @dismiss="today.dismissNotice()"
    />
    <p role="status" class="sr-only">{{ announcement }}</p>

    <div class="mt-4" @pointerdown.capture="onPointerDown">
      <p v-if="state.status === 'loading'" role="status">Loading today…</p>
      <div
        v-else-if="state.status === 'error'"
        role="alert"
        class="flex flex-col items-start gap-3"
      >
        <p>Error: {{ state.error }}</p>
        <button
          type="button"
          class="min-h-11 rounded-lg border border-current px-4"
          @click="today.retry()"
        >
          Retry
        </button>
      </div>
      <p v-else-if="rows.length === 0">
        Nothing for today. Cards you pin or that are due will show up here.
      </p>
      <!-- role="list": Safari drops list semantics once the markers are styled away. -->
      <VueDraggable
        v-else
        tag="ol"
        role="list"
        class="flex flex-col gap-2"
        :model-value="[...rows]"
        v-bind="DRAG_OPTIONS"
        :delay="LONG_PRESS_MS"
        :filter="isRefused"
        :prevent-on-filter="false"
        :disabled="pausedReason !== null"
        @update:model-value="onSorted"
        @choose="onChoose"
        @start="onStart"
        @unchoose="onUnchoose"
      >
        <TodayItem
          v-for="(item, index) in rows"
          :key="item.card_id"
          :item="item"
          :timezone="timezone"
          :now="now"
          :paused-notice-id="pausedReason ? pausedNoticeId : null"
          :can-finish="today.canFinish(item)"
          :is-first="index === 0"
          :is-last="index === rows.length - 1"
          :is-saving="savingIds.has(item.card_id)"
          :is-lifted="liftedId === item.card_id"
          :menu-open="openMenu === item.card_id"
          @update:menu-open="openMenu = $event ? item.card_id : null"
          @open="open"
          @done="act('finish', item.card_id, $event)"
          @tomorrow="act('postpone', item.card_id, $event)"
          @unpin="today.unpin(item.card_id, { projectId: item.project_id, title: item.title })"
          @move="moveBy(item.card_id, $event)"
        />
      </VueDraggable>
    </div>

    <TodayCardSheet :project-of="projectOf" :paused-reason="pausedReason" @changed="reload" />
  </div>
</template>
