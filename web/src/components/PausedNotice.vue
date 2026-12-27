<script setup lang="ts">
// The one-line "Changes paused" note shown under a screen's heading.
defineProps<{ reason: string | null }>()
</script>

<template>
  <p v-if="reason" class="mt-1 text-sm text-neutral-700 dark:text-neutral-300">
    Changes paused: {{ reason }}.
  </p>
</template>
