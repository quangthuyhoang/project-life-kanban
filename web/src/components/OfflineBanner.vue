<script setup lang="ts">
// Banner for an unreachable or unhealthy API; the screens stay usable read-only.
import { computed } from 'vue'
import type { ServerState } from '@/stores/serverStatus'

const props = defineProps<{ status: ServerState }>()
defineEmits<{ retry: [] }>()

const message = computed(() => {
  if (props.status === 'offline') {
    return 'Home server unreachable: you can view, but changes are paused.'
  }
  if (props.status === 'degraded') {
    return 'The server is having trouble: you can view, but changes are paused.'
  }
  return null
})
</script>

<template>
  <div role="status" aria-live="polite">
    <div
      v-if="message"
      class="flex items-center justify-between gap-3 bg-warning-surface px-4 py-2 text-sm text-neutral-900 dark:bg-warning-surface-dark dark:text-neutral-100"
    >
      <p><span class="font-semibold">Notice:</span> {{ message }}</p>
      <button
        type="button"
        class="min-h-11 shrink-0 rounded-lg border border-current px-4 font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
        @click="$emit('retry')"
      >
        Retry
      </button>
    </div>
  </div>
</template>
