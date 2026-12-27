<script setup lang="ts">
// One row of the Today list: title, project, badges, a calendar start time and the done state.
import { computed } from 'vue'
import CardBadges from '@/components/CardBadges.vue'
import { formatStart } from '@/lib/dates'
import type { TodayCandidate } from '@/api/types'

const props = defineProps<{
  item: TodayCandidate
  timezone: string
  now: Date
}>()

const isDone = computed(() => props.item.done_at !== null || props.item.column_category === 'done')

const startTime = computed(() => {
  const { source, start_at: startAt } = props.item
  if (source !== 'gcal' || startAt === null) return null
  return formatStart(startAt, props.timezone, props.now)
})
</script>

<template>
  <li class="rounded-lg border border-neutral-300 p-3 dark:border-neutral-700">
    <p class="flex flex-wrap items-center gap-x-2 text-sm text-neutral-700 dark:text-neutral-300">
      <span v-if="isDone" data-done class="font-semibold">
        <span aria-hidden="true">✓ </span>Done
      </span>
      <time v-if="startTime && item.start_at" :datetime="item.start_at" class="font-semibold">
        <span class="sr-only">Starts </span>{{ startTime }}
      </time>
      <span class="min-w-0 wrap-anywhere">
        <span class="sr-only">Project: </span>{{ item.project_name }}
      </span>
    </p>
    <p
      data-title
      class="mt-1 wrap-anywhere"
      :class="{ 'line-through text-neutral-600 dark:text-neutral-400': isDone }"
    >
      {{ item.title }}
    </p>
    <CardBadges
      class="mt-2"
      :due-at="item.due_at"
      :critical="item.critical"
      :priority="item.priority"
      :timezone="timezone"
      :now="now"
      :is-done="isDone"
    />
  </li>
</template>
