<script setup lang="ts">
// Due, critical and priority badges for a card. The text carries the meaning; colour only adds to it.
import { computed } from 'vue'
import { describeDue, type DueUrgency } from '@/lib/dates'
import { priorityLabel } from '@/lib/priority'

const props = defineProps<{
  dueAt: string | null
  critical: boolean
  criticalReason?: string | null
  priority: number
  timezone: string
  /** Passed in (see useNow) so labels move on without the card changing. */
  now: Date
  isDone?: boolean
}>()

const BADGE = 'max-w-full rounded-xl border px-2 py-0.5 text-xs break-words'
const NEUTRAL = 'border-neutral-400 text-neutral-700 dark:border-neutral-500 dark:text-neutral-300'
const DANGER =
  'border-current bg-danger-surface font-semibold text-danger-text dark:bg-danger-surface-dark dark:text-danger-text-dark'
const DUE_CLASSES: Readonly<Record<DueUrgency, string>> = {
  overdue: DANGER,
  today:
    'border-current bg-warning-surface font-semibold text-neutral-900 dark:bg-warning-surface-dark dark:text-neutral-100',
  soon: NEUTRAL,
  later: NEUTRAL,
}

const due = computed(() =>
  props.dueAt === null ? null : describeDue(props.dueAt, props.timezone, props.now, props.isDone),
)
const reason = computed(() => props.criticalReason?.trim() ?? '')
const priorityName = computed(() => priorityLabel(props.priority))
const hasBadges = computed(
  () => due.value !== null || props.critical || priorityName.value !== null,
)
</script>

<template>
  <!-- Spans, so the badges stay valid inside a card that is a button or link. -->
  <span v-if="hasBadges" class="flex flex-wrap gap-1">
    <!-- relative: keeps the absolutely positioned sr-only text inside scrolling containers. -->
    <span v-if="due" data-badge="due" :class="['relative', BADGE, DUE_CLASSES[due.urgency]]">
      <span class="sr-only">Due: </span>{{ due.label }}
    </span>
    <span v-if="critical" data-badge="critical" :class="[BADGE, DANGER]">
      {{ reason ? `Critical: ${reason}` : 'Critical' }}
    </span>
    <span v-if="priorityName" data-badge="priority" :class="[BADGE, NEUTRAL]">
      {{ priorityName }} priority
    </span>
  </span>
</template>
