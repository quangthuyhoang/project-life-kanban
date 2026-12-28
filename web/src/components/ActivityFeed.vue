<script setup lang="ts">
// The history of one card or one project as short sentences, newest first, a page at a time.
import { watch } from 'vue'
import { useActivityFeed } from '@/composables/useActivityFeed'

const props = defineProps<{
  projectId: string
  /** Null for the whole project's history. */
  cardId: string | null
  /** Changes when something new has happened that the list should show. */
  revision?: string
}>()

const { feed, lines, reload, retry, more } = useActivityFeed(() => ({
  projectId: props.projectId,
  cardId: props.cardId,
}))
watch(() => props.revision, reload)

const BUTTON = 'min-h-11 rounded-lg border border-neutral-400 px-4 disabled:opacity-50'
</script>

<template>
  <p v-if="feed.status === 'loading'" role="status">Loading activity…</p>
  <div v-else-if="feed.status === 'error'" role="alert" class="flex flex-col items-start gap-2">
    <p>Could not load the activity.</p>
    <button type="button" :class="BUTTON" @click="retry">Retry</button>
  </div>
  <p v-else-if="lines.length === 0">No activity yet.</p>
  <div v-else class="flex flex-col items-start gap-2">
    <!-- role="list": Safari drops list semantics once the markers are styled away. -->
    <ol role="list" class="w-full divide-y divide-neutral-300 dark:divide-neutral-700">
      <li v-for="line in lines" :key="line.id" class="py-2">
        <p class="wrap-anywhere">{{ line.text }}</p>
        <time :datetime="line.at" class="text-sm text-neutral-700 dark:text-neutral-300">
          {{ line.when }}
        </time>
      </li>
    </ol>
    <p v-if="feed.isMoreFailed" role="alert" class="text-sm">Could not load more.</p>
    <button
      v-if="feed.hasMore"
      type="button"
      :class="BUTTON"
      :disabled="feed.isLoadingMore"
      @click="more"
    >
      {{ feed.isLoadingMore ? 'Loading…' : 'Show more' }}
    </button>
  </div>
</template>
