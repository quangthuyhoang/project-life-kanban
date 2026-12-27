<script setup lang="ts">
// Today screen: today's date and the ordered Today list (read-only) with all data states.
import { computed, onMounted, watch } from 'vue'
import { storeToRefs } from 'pinia'
import PausedNotice from '@/components/PausedNotice.vue'
import TodayItem from '@/components/TodayItem.vue'
import { useNow } from '@/composables/useNow'
import { usePausedReason } from '@/composables/usePausedReason'
import { useRefreshOnResume } from '@/composables/useRefreshOnResume'
import { useTimezone } from '@/composables/useTimezone'
import { dayKey, formatDay } from '@/lib/dates'
import { useMeStore } from '@/stores/me'
import { useTodayStore } from '@/stores/today'

const me = useMeStore()
const today = useTodayStore()
const { state } = storeToRefs(today)
const pausedReason = usePausedReason()
const timezone = useTimezone()
const now = useNow()

const todayKey = computed(() => dayKey(now.value, timezone.value))
const heading = computed(() => formatDay(now.value, timezone.value))

function refresh(): void {
  today.load().catch(() => undefined)
}

onMounted(() => {
  refresh()
  // Only the profile's timezone depends on this; the list never waits for it.
  me.load().catch(() => undefined)
})

useRefreshOnResume(() => today.load())
// An app left in the foreground past midnight gets no visibility event.
watch(todayKey, refresh)
</script>

<template>
  <h1 class="text-2xl font-semibold">Today</h1>
  <p class="mt-1 text-neutral-700 dark:text-neutral-300">
    <time :datetime="todayKey ?? undefined">{{ heading }}</time>
  </p>
  <PausedNotice :reason="pausedReason" />

  <div class="mt-4 max-w-2xl">
    <p v-if="state.status === 'loading'" role="status">Loading today…</p>
    <div v-else-if="state.status === 'error'" role="alert" class="flex flex-col items-start gap-3">
      <p>Error: {{ state.error }}</p>
      <button
        type="button"
        class="min-h-11 rounded-lg border border-current px-4"
        @click="today.retry()"
      >
        Retry
      </button>
    </div>
    <p v-else-if="state.data.length === 0">
      Nothing for today. Cards you pin or that are due will show up here.
    </p>
    <!-- role="list": Safari drops list semantics once the markers are styled away. -->
    <ol v-else role="list" class="flex flex-col gap-2">
      <TodayItem
        v-for="item in state.data"
        :key="item.card_id"
        :item="item"
        :timezone="timezone"
        :now="now"
      />
    </ol>
  </div>
</template>
