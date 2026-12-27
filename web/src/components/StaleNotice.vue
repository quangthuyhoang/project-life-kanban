<script setup lang="ts">
// The one quiet line for a screen that keeps failing to refresh: how old what it shows is.
import { computed } from 'vue'
import { useNow } from '@/composables/useNow'
import { formatStart } from '@/lib/dates'

const props = defineProps<{
  /** When refreshing was last given up on; null while it works. */
  gaveUpAt: number | null
  loadedAt: Date | null
  /** "Changes paused" is above and has said why, so only the age is added. */
  isPaused: boolean
  timeZone: string
}>()

const now = useNow()
const time = computed(() => {
  const { gaveUpAt, loadedAt } = props
  // A load since then, from whatever started it, makes the screen current again.
  if (gaveUpAt === null || loadedAt === null || loadedAt.getTime() > gaveUpAt) return null
  return formatStart(loadedAt, props.timeZone, now.value)
})
</script>

<template>
  <p v-if="time" role="status" class="mt-1 text-sm text-neutral-700 dark:text-neutral-300">
    {{ isPaused ? '' : 'Could not refresh. ' }}Last updated {{ time }}.
  </p>
</template>
