<script setup lang="ts">
// The message after "done" or "tomorrow", with Undo. It goes after a few seconds, but never while
// it has the focus or the mouse is over it.
import { onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import type { TodayNotice } from '@/stores/today'

const props = defineProps<{ notice: TodayNotice | null; pausedReason: string | null }>()
const emit = defineEmits<{ undo: []; dismiss: [] }>()

const button = useTemplateRef<HTMLButtonElement>('button')
const hasFocus = ref(false)
const isHovered = ref(false)
let timer: number | undefined

function restart(): void {
  window.clearTimeout(timer)
  if (!props.notice || hasFocus.value || isHovered.value) return
  timer = window.setTimeout(() => emit('dismiss'), UNDO_MS)
}

watch(
  () => props.notice?.key,
  () => {
    // The button that had the focus may be gone, and a removed element sends no focusout.
    hasFocus.value = hasFocus.value && document.activeElement === button.value
    if (!props.notice) isHovered.value = false
    restart()
  },
  { immediate: true },
)
watch([hasFocus, isHovered], restart)
onBeforeUnmount(() => window.clearTimeout(timer))

function onPointerEnter(event: PointerEvent): void {
  // A tap also "enters", and nothing says when a finger has left.
  if (event.pointerType === 'mouse') isHovered.value = true
}

defineExpose({
  focusUndo: (): void => button.value?.focus(),
})
</script>

<script lang="ts">
export const UNDO_MS = 6_000
</script>

<template>
  <!-- Always here, so that screen readers notice the message arriving. -->
  <div
    class="pointer-events-none fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-20 flex flex-col items-center gap-2 md:bottom-4 md:left-60"
  >
    <!-- What failed, where it is seen however far down the list the user is. -->
    <slot />
    <div
      :class="
        notice
          ? 'pointer-events-auto flex w-full max-w-md items-center gap-2 rounded-lg bg-neutral-900 py-1 pr-1 pl-4 text-white shadow-lg dark:bg-neutral-100 dark:text-neutral-900'
          : ''
      "
      @focusin="hasFocus = true"
      @focusout="hasFocus = false"
      @pointerenter="onPointerEnter"
      @pointerleave="isHovered = false"
    >
      <p role="status" class="min-w-0 flex-1 py-2 text-sm wrap-anywhere">{{ notice?.message }}</p>
      <button
        v-if="notice?.canUndo"
        ref="button"
        type="button"
        class="min-h-11 shrink-0 rounded-lg px-3 font-semibold underline focus-visible:outline-2 focus-visible:-outline-offset-2 disabled:opacity-50"
        :disabled="pausedReason !== null"
        @click="emit('undo')"
      >
        Undo
      </button>
    </div>
  </div>
</template>
