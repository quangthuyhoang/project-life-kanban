<script setup lang="ts">
// One card on a board: a button showing its title and badges, which opens it.
import CardBadges from '@/components/CardBadges.vue'
import type { BoardCard } from '@/stores/board'

defineProps<{
  card: BoardCard
  /** Done cards are never shown as overdue. */
  isDone: boolean
  timezone: string
  now: Date
  /** A change to it has been on its way for longer than a moment. */
  isSaving?: boolean
}>()
const emit = defineEmits<{ open: [cardId: string] }>()
</script>

<template>
  <!-- A button still lets swipes and scrolls that start on it through. -->
  <button
    type="button"
    aria-haspopup="dialog"
    :disabled="card.isPending"
    class="flex min-h-11 w-full flex-col gap-2 rounded-lg border border-neutral-300 bg-white p-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 dark:border-neutral-700 dark:bg-neutral-900"
    @click="emit('open', card.id)"
  >
    <span class="wrap-anywhere">{{ card.title }}</span>
    <span v-if="card.isPending || isSaving" class="text-xs text-neutral-700 dark:text-neutral-300">
      Saving…
    </span>
    <CardBadges
      :due-at="card.due_at"
      :critical="card.critical"
      :critical-reason="card.critical_reason"
      :priority="card.priority"
      :timezone="timezone"
      :now="now"
      :is-done="isDone"
    />
  </button>
</template>
