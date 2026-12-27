<script setup lang="ts">
// A ring filled by done out of done + open. Decoration only: put the numbers next to it as text.
import { computed } from 'vue'

const props = defineProps<{ done: number; open: number; color: string }>()

const RADIUS = 16
const LENGTH = 2 * Math.PI * RADIUS
const filled = computed(() => {
  const total = props.done + props.open
  return total === 0 ? 0 : (props.done / total) * LENGTH
})
</script>

<template>
  <svg aria-hidden="true" viewBox="0 0 40 40" class="size-10 shrink-0 -rotate-90">
    <circle
      cx="20"
      cy="20"
      :r="RADIUS"
      fill="none"
      stroke-width="6"
      class="stroke-neutral-300 dark:stroke-neutral-700"
    />
    <circle
      v-if="filled > 0"
      cx="20"
      cy="20"
      :r="RADIUS"
      fill="none"
      stroke-width="6"
      :stroke="color"
      :stroke-dasharray="`${filled} ${LENGTH}`"
    />
  </svg>
</template>
