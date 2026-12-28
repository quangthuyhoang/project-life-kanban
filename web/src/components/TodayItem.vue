<script setup lang="ts">
// One row of the Today list: opens its card, swipes to done or tomorrow, and has buttons for both
// and a menu for moving and unpinning.
import { computed, nextTick, useId, useTemplateRef, watch } from 'vue'
import CardBadges from '@/components/CardBadges.vue'
import { SWIPE_THRESHOLD_PX, useSwipe } from '@/composables/useSwipe'
import { formatStart } from '@/lib/dates'
import { isDone, isPinned } from '@/lib/todayList'
import type { TodayCandidate } from '@/api/types'

const props = defineProps<{
  item: TodayCandidate
  timezone: string
  now: Date
  /** Why changes are off, as the id of the element that says so. */
  pausedNoticeId: string | null
  /** Whether the user's role completes this card. */
  canFinish: boolean
  isFirst: boolean
  isLast: boolean
  /** A change to it has been on its way for longer than a moment. */
  isSaving: boolean
  /** Picked up for reordering, so no swipe or tap. */
  isLifted: boolean
}>()
const isMenuOpen = defineModel<boolean>('menuOpen', { required: true })
const emit = defineEmits<{
  open: [cardId: string]
  done: [isFromKeyboard: boolean]
  tomorrow: [isFromKeyboard: boolean]
  unpin: []
  move: [step: -1 | 1]
}>()

const menuId = useId()
const reasonId = useId()
const done = computed(() => isDone(props.item))
const isPaused = computed(() => props.pausedNoticeId !== null)

const startTime = computed(() => {
  const { source, start_at: startAt } = props.item
  if (source !== 'gcal' || startAt === null) return null
  return formatStart(startAt, props.timezone, props.now)
})

const swipe = useSwipe({
  canSwipe: (direction) =>
    !isPaused.value && !done.value && (direction === 'left' || props.canFinish),
  onSwipe: (direction) => (direction === 'right' ? emit('done', false) : emit('tomorrow', false)),
})
const { offset } = swipe
const isPastThreshold = computed(() => Math.abs(offset.value) >= SWIPE_THRESHOLD_PX)

watch(
  () => props.isLifted,
  (isLifted) => {
    if (isLifted) swipe.cancel()
  },
)

// A menu opened at the foot of the screen would sit under the tab bar.
const menu = useTemplateRef<HTMLElement>('menu')
watch(isMenuOpen, async (isOpen) => {
  if (!isOpen) return
  await nextTick()
  menu.value?.scrollIntoView?.({ block: 'nearest' })
})

let lastPointerType = ''
function onPointerDown(event: PointerEvent): void {
  lastPointerType = event.pointerType
  swipe.onPointerDown(event)
}

// A long press would otherwise open the browser's own menu; a right click still does.
function onContextMenu(event: Event): void {
  if (lastPointerType === 'touch') event.preventDefault()
}

function closeMenu(event: KeyboardEvent): void {
  if (!isMenuOpen.value) return
  isMenuOpen.value = false
  const toggle = event.currentTarget
  if (toggle instanceof HTMLElement) toggle.querySelector<HTMLElement>('[data-menu]')?.focus()
}

const ACTION =
  'min-h-11 min-w-11 rounded-lg px-3 text-sm font-semibold text-accent focus-visible:outline-2 focus-visible:-outline-offset-2 disabled:opacity-50 dark:text-accent-dark'
</script>

<template>
  <li
    :data-card-id="item.card_id"
    class="relative touch-pan-y touch-pinch-zoom overflow-hidden rounded-lg select-none [-webkit-touch-callout:none]"
    @pointerdown="onPointerDown"
    @pointermove="swipe.onPointerMove"
    @pointerup="swipe.onPointerUp"
    @pointercancel="swipe.cancel"
    @click.capture="swipe.onClickCapture"
    @contextmenu="onContextMenu"
    @keydown.esc="closeMenu"
  >
    <!-- What letting go will do. Without motion the row stays put and this lies over it. -->
    <div
      v-if="offset !== 0"
      data-swipe-label
      aria-hidden="true"
      class="absolute inset-0 flex items-center rounded-lg px-4 font-semibold motion-reduce:z-10"
      :class="[
        offset > 0 ? 'justify-start' : 'justify-end',
        isPastThreshold
          ? 'bg-accent text-white dark:bg-accent-dark dark:text-neutral-900'
          : 'bg-neutral-200 text-neutral-900 dark:bg-neutral-700 dark:text-neutral-100',
      ]"
    >
      <span v-if="offset > 0">✓ {{ isPastThreshold ? 'Release: done' : 'Done' }}</span>
      <span v-else>{{ isPastThreshold ? 'Release: tomorrow' : 'Tomorrow' }} →</span>
    </div>

    <div
      data-row
      class="relative rounded-lg border border-neutral-300 bg-white motion-safe:translate-x-(--swipe) dark:border-neutral-700 dark:bg-neutral-900"
      :class="{ 'motion-safe:transition-transform': offset === 0 }"
      :style="{ '--swipe': `${offset}px` }"
    >
      <div class="flex">
        <button
          type="button"
          data-open
          aria-haspopup="dialog"
          class="flex min-h-11 min-w-0 flex-1 flex-col gap-1 rounded-lg p-3 pb-1 text-left focus-visible:outline-2 focus-visible:-outline-offset-2"
          @click="emit('open', item.card_id)"
        >
          <span
            class="flex flex-wrap items-center gap-x-2 text-sm text-neutral-700 dark:text-neutral-300"
          >
            <span v-if="done" data-done class="font-semibold">
              <span aria-hidden="true">✓ </span>Done
            </span>
            <time v-if="startTime && item.start_at" :datetime="item.start_at" class="font-semibold">
              <span class="sr-only">Starts </span>{{ startTime }}
            </time>
            <span class="min-w-0 wrap-anywhere">
              <span class="sr-only">Project: </span>{{ item.project_name }}
            </span>
            <span v-if="item.reasons.includes('carried_over')">From an earlier day</span>
          </span>
          <span
            data-title
            class="wrap-anywhere"
            :class="{ 'line-through text-neutral-600 dark:text-neutral-400': done }"
          >
            {{ item.title }}
          </span>
          <CardBadges
            :due-at="item.due_at"
            :critical="item.critical"
            :priority="item.priority"
            :timezone="timezone"
            :now="now"
            :is-done="done"
          />
        </button>
        <!-- For a mouse; touch picks the row up with a long press, keyboards use the menu. -->
        <span
          data-handle
          aria-hidden="true"
          title="Drag to reorder"
          class="hidden size-11 shrink-0 cursor-grab items-center justify-center text-neutral-500 pointer-fine:flex"
        >
          ⠿
        </span>
      </div>

      <div class="flex items-center justify-end gap-1 px-1">
        <!-- Comes and goes by itself, so it must never be what a finger is on. -->
        <p v-if="isSaving" class="pointer-events-none mr-auto px-2 text-xs">Saving…</p>
        <template v-if="!done">
          <button
            v-if="canFinish"
            type="button"
            data-done-button
            :class="ACTION"
            :disabled="isPaused"
            :aria-describedby="pausedNoticeId ?? undefined"
            @click="emit('done', $event.detail === 0)"
          >
            <span aria-hidden="true">✓ </span>Done<span class="sr-only">: {{ item.title }}</span>
          </button>
          <button
            type="button"
            data-tomorrow-button
            :class="ACTION"
            :disabled="isPaused"
            :aria-describedby="pausedNoticeId ?? undefined"
            @click="emit('tomorrow', $event.detail === 0)"
          >
            <span aria-hidden="true">→ </span>Tomorrow<span class="sr-only"
              >: {{ item.title }}</span
            >
          </button>
        </template>
        <button
          type="button"
          data-menu
          :class="ACTION"
          :aria-label="`More actions for ${item.title}`"
          :aria-expanded="isMenuOpen"
          :aria-controls="isMenuOpen ? menuId : undefined"
          @click="isMenuOpen = !isMenuOpen"
        >
          <span aria-hidden="true">⋯</span>
        </button>
      </div>

      <div
        v-if="isMenuOpen"
        :id="menuId"
        ref="menu"
        role="group"
        :aria-label="`Actions for ${item.title}`"
        class="flex scroll-mb-24 flex-wrap items-center border-t border-neutral-300 px-1 md:scroll-mb-4 dark:border-neutral-700"
      >
        <button
          type="button"
          data-move="up"
          :class="ACTION"
          :disabled="isPaused || isFirst"
          :aria-describedby="pausedNoticeId ?? undefined"
          @click="emit('move', -1)"
        >
          Move up
        </button>
        <button
          type="button"
          data-move="down"
          :class="ACTION"
          :disabled="isPaused || isLast"
          :aria-describedby="pausedNoticeId ?? undefined"
          @click="emit('move', 1)"
        >
          Move down
        </button>
        <template v-if="!done">
          <button
            type="button"
            :class="ACTION"
            :disabled="isPaused || !canFinish"
            :aria-describedby="pausedNoticeId ?? (canFinish ? undefined : reasonId)"
            @click="emit('done', $event.detail === 0)"
          >
            Done
          </button>
          <button
            type="button"
            :class="ACTION"
            :disabled="isPaused"
            :aria-describedby="pausedNoticeId ?? undefined"
            @click="emit('tomorrow', $event.detail === 0)"
          >
            Tomorrow
          </button>
        </template>
        <button
          v-if="isPinned(item)"
          type="button"
          :class="ACTION"
          :disabled="isPaused"
          :aria-describedby="pausedNoticeId ?? undefined"
          @click="emit('unpin')"
        >
          Unpin
        </button>
        <p v-if="!done && !canFinish" :id="reasonId" class="w-full px-3 pb-2 text-sm">
          Your role can’t complete this card.
        </p>
      </div>
    </div>
  </li>
</template>
