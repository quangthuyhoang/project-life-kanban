<script setup lang="ts">
// One card on a board: title and badges. Not interactive yet, so no button or link semantics.
import CardBadges from '@/components/CardBadges.vue'
import type { BoardCard } from '@/stores/board'

defineProps<{
  card: BoardCard
  /** Done cards are never shown as overdue. */
  isDone: boolean
  timezone: string
  now: Date
}>()
</script>

<template>
  <div
    class="flex flex-col gap-2 rounded-lg border border-neutral-300 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-900"
  >
    <p class="wrap-anywhere">{{ card.title }}</p>
    <CardBadges
      :due-at="card.due_at"
      :critical="card.critical"
      :critical-reason="card.critical_reason"
      :priority="card.priority"
      :timezone="timezone"
      :now="now"
      :is-done="isDone"
    />
  </div>
</template>
