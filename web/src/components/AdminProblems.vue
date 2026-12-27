<script setup lang="ts">
// Project and column changes that failed after their sheet or screen had gone.
import type { AdminProblem } from '@/stores/projectAdmin'

defineProps<{ problems: readonly AdminProblem[] }>()
const emit = defineEmits<{ dismiss: [key: number] }>()
</script>

<template>
  <div
    v-for="problem in problems"
    :key="problem.key"
    role="alert"
    class="mt-2 flex shrink-0 items-start justify-between gap-2"
  >
    <p class="min-w-0 wrap-anywhere">{{ problem.message }}</p>
    <button type="button" class="min-h-11 shrink-0 underline" @click="emit('dismiss', problem.key)">
      Dismiss
    </button>
  </div>
</template>
