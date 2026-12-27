<script setup lang="ts">
// "Move to…": the project's columns, the current one marked and the ones not allowed disabled.
import type { BoardColumn } from '@/stores/board'

defineProps<{
  columns: readonly BoardColumn[]
  currentId: string | null
  isAllowed: (column: BoardColumn) => boolean
}>()
const emit = defineEmits<{ choose: [column: BoardColumn] }>()
</script>

<template>
  <ul class="flex flex-col gap-2">
    <li v-for="column in columns" :key="column.id">
      <button
        type="button"
        class="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-neutral-400 px-4 text-left disabled:opacity-50"
        :disabled="column.id === currentId || !isAllowed(column)"
        :aria-current="column.id === currentId ? 'true' : undefined"
        @click="emit('choose', column)"
      >
        <span class="min-w-0 wrap-anywhere">{{ column.name }}</span>
        <span v-if="column.id === currentId" class="text-sm">✓ Current</span>
        <span v-else-if="!isAllowed(column)" class="text-sm">Not allowed</span>
      </button>
    </li>
  </ul>
</template>
