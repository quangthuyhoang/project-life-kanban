<script setup lang="ts">
// Why a write failed and what changed on the server, announced where the action was.
import type { SheetProblem } from '@/composables/useCardSheet'

defineProps<{ problem: SheetProblem }>()
</script>

<template>
  <div
    role="alert"
    class="rounded-lg bg-danger-surface p-3 text-sm text-danger-text dark:bg-danger-surface-dark dark:text-danger-text-dark"
  >
    <p>{{ problem.message }}</p>
    <ul>
      <li v-for="line in problem.changes" :key="line">{{ line }}</li>
    </ul>
    <slot />
  </div>
</template>
