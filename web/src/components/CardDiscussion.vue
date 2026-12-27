<script setup lang="ts">
// Below a card's fields: its comments and its activity, as two collapsible parts. Comments load
// with the sheet; activity when it is opened.
import { computed, ref, useId, watch } from 'vue'
import ActivityFeed from '@/components/ActivityFeed.vue'
import CardComments from '@/components/CardComments.vue'
import { useCommentsStore } from '@/stores/comments'
import type { Card } from '@/api/types'

const props = defineProps<{ card: Card; readOnlyReason: string | null }>()

const id = useId()
const comments = useCommentsStore()
const isShowingComments = ref(true)
const isShowingActivity = ref(false)

const count = computed(() => comments.comments(props.card.id).length)
// A change to the card or a saved comment is one more thing that happened.
const revision = computed(() => `${props.card.version}:${comments.saved}`)

// A failure said in a closed part would not be seen.
watch(
  () => {
    const { error, edits } = comments.box(props.card.id)
    return error !== null || [...edits.values()].some((edit) => edit.error !== null)
  },
  (hasFailed) => {
    if (hasFailed) isShowingComments.value = true
  },
)

const HEADING =
  'flex min-h-11 w-full items-center justify-between text-left font-semibold focus-visible:outline-2'
</script>

<template>
  <div class="border-t border-neutral-300 pt-2 dark:border-neutral-700">
    <section>
      <h3>
        <button
          type="button"
          :class="HEADING"
          :aria-expanded="isShowingComments"
          :aria-controls="`${id}-comments`"
          @click="isShowingComments = !isShowingComments"
        >
          <span
            >Comments<template v-if="count"> ({{ count }})</template></span
          >
          <span aria-hidden="true">{{ isShowingComments ? '−' : '+' }}</span>
        </button>
      </h3>
      <!-- Hidden rather than removed, so that it loads with the sheet and stays loaded. -->
      <div v-show="isShowingComments" :id="`${id}-comments`">
        <CardComments
          :card-id="card.id"
          :project-id="card.project_id"
          :card-title="card.title"
          :read-only-reason="readOnlyReason"
        />
      </div>
    </section>
    <section class="mt-2">
      <h3>
        <button
          type="button"
          :class="HEADING"
          :aria-expanded="isShowingActivity"
          :aria-controls="`${id}-activity`"
          @click="isShowingActivity = !isShowingActivity"
        >
          <span>Activity</span>
          <span aria-hidden="true">{{ isShowingActivity ? '−' : '+' }}</span>
        </button>
      </h3>
      <div :id="`${id}-activity`">
        <ActivityFeed
          v-if="isShowingActivity"
          :project-id="card.project_id"
          :card-id="card.id"
          :revision="revision"
        />
      </div>
    </section>
  </div>
</template>
