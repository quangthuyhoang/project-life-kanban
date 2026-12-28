<script setup lang="ts">
// Today's quiet line: the latest thing that happened across the user's projects. Tapping it opens
// that card. Absent when there is nothing, or it can't be loaded.
import { computed, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { useNow } from '@/composables/useNow'
import { useTimezone } from '@/composables/useTimezone'
import { describeEvent } from '@/lib/activity'
import { formatMoment } from '@/lib/dates'
import { useActivityStore } from '@/stores/activity'
import { useTodayStore } from '@/stores/today'

const activity = useActivityStore()
const today = useTodayStore()
const timezone = useTimezone()
const now = useNow()

const line = computed(() => {
  const { latest } = activity
  if (!latest?.event.card_id) return null
  const { event, names } = latest
  const title = event.cards ? `“${event.cards.title}”` : 'a card'
  return {
    cardId: latest.event.card_id,
    text: describeEvent(event, { ...names, timeZone: timezone.value }, title),
    when: formatMoment(event.created_at, timezone.value, now.value),
  }
})

// Read with the list, without waiting for it: every newly loaded list (on arrival, on resume,
// after a change) may have something new behind it.
watch(
  () => today.state,
  () => activity.loadLatest().catch(() => undefined),
  { immediate: true },
)
</script>

<template>
  <RouterLink
    v-if="line"
    :to="{ query: { card: line.cardId } }"
    class="mt-2 flex min-h-11 items-center gap-2 text-sm text-neutral-700 dark:text-neutral-300"
  >
    <span class="min-w-0 truncate underline">{{ line.text }}</span>
    <span class="shrink-0">{{ line.when }}</span>
  </RouterLink>
</template>
