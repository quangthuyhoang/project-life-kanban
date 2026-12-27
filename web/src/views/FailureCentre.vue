<script setup lang="ts">
// Everything that failed out of sight, in the app shell on every signed-in screen until dismissed
// or resolved. Also asks before the page is left while something could still be lost.
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import { usePausedReason } from '@/composables/usePausedReason'
import { useBoardStore } from '@/stores/board'
import { useFailuresStore, type Failure } from '@/stores/failures'
import { useProjectAdminStore } from '@/stores/projectAdmin'

const router = useRouter()
const board = useBoardStore()
const admin = useProjectAdminStore()
const failures = useFailuresStore()
const { list, retrying } = storeToRefs(failures)
const pausedReason = usePausedReason()

// A live region of its own, there before anything fails, so that each one is read out once.
const announcement = ref('')
watch(list, (next, previous) => {
  const said = new Set(previous.map((failure) => failure.message))
  const fresh = next.filter((failure) => !said.has(failure.message))
  if (fresh.length) announcement.value = fresh.map((failure) => failure.message).join(' ')
})

const isAtRisk = computed(() => list.value.length > 0 || board.isWriting || admin.isWriting)
function askFirst(event: BeforeUnloadEvent): void {
  event.preventDefault()
}
watch(
  isAtRisk,
  (atRisk) => {
    if (atRisk) window.addEventListener('beforeunload', askFirst)
    else window.removeEventListener('beforeunload', askFirst)
  },
  { immediate: true },
)
onScopeDispose(() => window.removeEventListener('beforeunload', askFirst))

function canRetry(failure: Failure): boolean {
  return failure.kind === 'add' || failure.kind === 'new-project' || failure.kind === 'new-column'
}

async function retry(failure: Failure): Promise<void> {
  if (await failures.retry(failure.key)) announcement.value = 'Saved.'
}

function openCard(projectId: string, cardId: string): void {
  router.push({ path: `/projects/${projectId}`, query: { card: cardId } }).catch(() => undefined)
}

function openBoard(projectId: string): void {
  router.push(`/projects/${projectId}`).catch(() => undefined)
}

const BUTTON = 'min-h-11 min-w-11 px-2 underline disabled:opacity-50'
</script>

<template>
  <p role="status" class="sr-only">{{ announcement }}</p>
  <!-- Scrolls on its own, so that several never push the screen away. -->
  <section
    v-if="list.length"
    aria-label="Not saved"
    class="max-h-[35dvh] overflow-y-auto border-t border-neutral-300 bg-danger-surface px-4 py-2 text-sm text-danger-text dark:border-neutral-700 dark:bg-danger-surface-dark dark:text-danger-text-dark"
  >
    <h2 class="font-semibold">Not saved ({{ list.length }})</h2>
    <p v-if="pausedReason && list.some(canRetry)">Changes paused: {{ pausedReason }}.</p>
    <!-- role="list": Safari drops list semantics once the markers are styled away. -->
    <ul role="list" class="divide-y divide-current/30">
      <li v-for="failure in list" :key="failure.key" class="py-1">
        <p class="wrap-anywhere">{{ failure.message }}</p>
        <details v-if="failure.kind === 'save'">
          <summary class="min-h-11 content-center underline">What you typed</summary>
          <p class="font-semibold wrap-anywhere">{{ failure.draft.title }}</p>
          <p class="whitespace-pre-wrap wrap-anywhere">{{ failure.draft.notes }}</p>
        </details>
        <div class="flex flex-wrap gap-2">
          <button
            v-if="canRetry(failure)"
            type="button"
            :class="BUTTON"
            :disabled="pausedReason !== null || retrying.has(failure.key)"
            @click="retry(failure)"
          >
            {{ retrying.has(failure.key) ? 'Trying…' : 'Try again' }}
          </button>
          <button
            v-if="failure.kind === 'save'"
            type="button"
            :class="BUTTON"
            @click="openCard(failure.projectId, failure.card.id)"
          >
            Open card
          </button>
          <button
            v-else-if="failure.kind === 'card'"
            type="button"
            :class="BUTTON"
            @click="openCard(failure.projectId, failure.cardId)"
          >
            Open card
          </button>
          <button
            v-else-if="failure.kind !== 'new-project'"
            type="button"
            :class="BUTTON"
            @click="openBoard(failure.projectId)"
          >
            Open board
          </button>
          <button
            type="button"
            :class="BUTTON"
            :disabled="retrying.has(failure.key)"
            @click="failures.dismiss(failure.key)"
          >
            Dismiss
          </button>
        </div>
      </li>
    </ul>
  </section>
</template>
