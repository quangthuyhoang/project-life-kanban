<script setup lang="ts">
// "Pin to Today" or "Unpin from Today" for one card, shown in the card sheet.
import { onBeforeUnmount, ref, useId, watch } from 'vue'
import { useTimezone } from '@/composables/useTimezone'
import { dayKey } from '@/lib/dates'
import { supabase } from '@/lib/supabase'
import { useTodayStore } from '@/stores/today'

const props = defineProps<{
  cardId: string
  projectId: string
  title: string
  /** When a calendar event starts; null for any other card. */
  eventStartAt?: string | null
  pausedReason: string | null
}>()

const timezone = useTimezone()
const pausedId = useId()
/** Null until known, and if it can't be read: then there is no button. */
const isPinned = ref<boolean | null>(null)
const problem = ref('')
// Which read or click the answer on screen belongs to.
let latest = 0

async function read(): Promise<void> {
  const request = ++latest
  isPinned.value = null
  problem.value = ''
  try {
    const day = dayKey(new Date(), timezone.value) ?? ''
    const { data, error } = await supabase
      .from('today_items')
      .select('day, done_at')
      .eq('card_id', props.cardId)
      .lte('day', day)
    if (error || request !== latest) return
    // An unfinished pin of an earlier day keeps the card on Today too, except that of a calendar
    // event that has happened (the carry-over rule of today_candidates()).
    const start = props.eventStartAt
    const isOver = start != null && (dayKey(start, timezone.value) ?? day) < day
    isPinned.value = data.some((pin) => pin.day === day || (pin.done_at === null && !isOver))
  } catch {
    // Left out rather than guessed.
  }
}

watch(() => props.cardId, read, { immediate: true })

// A failure after this button has gone is said by the app instead.
let isGone = false
onBeforeUnmount(() => (isGone = true))
let clicks = 0

async function toggle(): Promise<void> {
  const was = isPinned.value
  if (was === null) return
  const request = ++latest
  const today = useTodayStore()
  isPinned.value = !was
  problem.value = ''
  const { cardId, projectId, title } = props
  const click = ++clicks
  // Said here while the button shows that card; after a newer click, that one's outcome counts.
  const isSaidHere = (): boolean => props.cardId === cardId && (!isGone || click !== clicks)
  const send = was ? today.unpin : today.pin
  const result = await send(cardId, { projectId, title }, isSaidHere)
  if (result.status !== 'failed' || request !== latest) return
  isPinned.value = was
  problem.value = result.message
}
</script>

<template>
  <div v-if="isPinned !== null" class="flex flex-col gap-1">
    <button
      type="button"
      class="min-h-11 rounded-lg border border-neutral-400 px-4 disabled:opacity-50"
      :disabled="pausedReason !== null"
      :aria-describedby="pausedReason ? pausedId : undefined"
      @click="toggle"
    >
      {{ isPinned ? 'Unpin from Today' : 'Pin to Today' }}
    </button>
    <span v-if="pausedReason" :id="pausedId" class="sr-only">
      Changes paused: {{ pausedReason }}.
    </span>
    <p v-if="problem" role="alert" class="text-sm">{{ problem }}</p>
  </div>
</template>
