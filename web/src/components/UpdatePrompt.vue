<script setup lang="ts">
// Toast that offers a service-worker update (or confirms offline readiness) on every route.
import { computed } from 'vue'
import { useRegisterSW } from 'virtual:pwa-register/vue'

const { needRefresh, offlineReady, updateServiceWorker } = useRegisterSW({
  onRegisterError(error: unknown) {
    // Registration failing only means no offline support; never bother the user.
    console.error('Service worker registration failed', error)
  },
})

const isVisible = computed(() => needRefresh.value || offlineReady.value)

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
    class="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
  >
    <div
      v-if="isVisible"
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
