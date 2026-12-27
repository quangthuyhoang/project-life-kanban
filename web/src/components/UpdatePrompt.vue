<script setup lang="ts">
// Toast that offers a service-worker update (or confirms offline readiness) on every route.
import { computed, onScopeDispose, useTemplateRef, watch } from 'vue'
import { useRegisterSW } from 'virtual:pwa-register/vue'

// On phones the bottom tab bar (3.5rem plus safe area) sits where the toast would be.
defineProps<{ aboveTabBar: boolean }>()

const OFFLINE_READY_VISIBLE_MS = 5000

const { needRefresh, offlineReady, updateServiceWorker } = useRegisterSW({
  onRegisterError(error: unknown) {
    // Registration failing only means no offline support; never bother the user.
    console.error('Service worker registration failed', error)
  },
})

// Only the informational message times out; the update prompt stays until acted on.
let hideTimer: ReturnType<typeof setTimeout> | undefined
watch(offlineReady, (isReady) => {
  clearTimeout(hideTimer)
  if (isReady)
    hideTimer = setTimeout(() => {
      offlineReady.value = false
    }, OFFLINE_READY_VISIBLE_MS)
})
onScopeDispose(() => clearTimeout(hideTimer))

const isVisible = computed(() => needRefresh.value || offlineReady.value)

// Other messages at the foot of the screen (UndoToast) stack above this one by this much.
const SPACE = '--update-prompt-space'
const GAP_PX = 8
const card = useTemplateRef<HTMLElement>('card')
let observer: ResizeObserver | null = null

function claimSpace(element: HTMLElement | null): void {
  observer?.disconnect()
  observer = null
  const { style } = document.documentElement
  if (!element) {
    style.removeProperty(SPACE)
    return
  }
  const measure = (): void => style.setProperty(SPACE, `${element.offsetHeight + GAP_PX}px`)
  measure()
  // The text wraps differently when the screen turns.
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(measure)
    observer.observe(element)
  }
}
watch(card, claimSpace, { flush: 'post' })
onScopeDispose(() => claimSpace(null))

function dismiss(): void {
  needRefresh.value = false
  offlineReady.value = false
}

function reload(): void {
  updateServiceWorker(true).catch(() => undefined)
}
</script>

<template>
  <div
    role="status"
    aria-live="polite"
    class="pointer-events-none fixed inset-x-0 z-50 flex justify-center p-4 md:bottom-0"
    :class="
      aboveTabBar
        ? 'bottom-[calc(3.5rem+env(safe-area-inset-bottom))]'
        : 'bottom-0 pb-[max(1rem,env(safe-area-inset-bottom))]'
    "
  >
    <div
      v-if="isVisible"
      ref="card"
      class="pointer-events-auto flex w-full max-w-md items-center justify-between gap-3 rounded-xl border border-neutral-300 bg-white px-4 py-2 text-sm text-neutral-900 shadow-lg motion-safe:transition-opacity dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100"
    >
      <p v-if="needRefresh">New version available</p>
      <p v-else>Ready to work offline</p>
      <div class="flex shrink-0 items-center gap-2">
        <button
          v-if="needRefresh"
          type="button"
          class="min-h-11 rounded-lg bg-accent px-4 font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 dark:bg-accent-dark dark:text-neutral-900"
          @click="reload"
        >
          Reload
        </button>
        <button
          type="button"
          class="min-h-11 min-w-11 rounded-lg border border-current px-3 font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
          aria-label="Dismiss"
          @click="dismiss"
        >
          <span aria-hidden="true">&times;</span>
        </button>
      </div>
    </div>
  </div>
</template>
