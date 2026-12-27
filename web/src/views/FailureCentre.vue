<script setup lang="ts">
// Everything that failed out of sight, in the app shell on every signed-in screen until dismissed
// or resolved. Also asks before the page is left while something could still be lost.
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import { usePausedReason } from '@/composables/usePausedReason'
import { useBoardStore } from '@/stores/board'
import { useCommentsStore } from '@/stores/comments'
import { useFailuresStore, type Failure } from '@/stores/failures'
import { useProjectAdminStore } from '@/stores/projectAdmin'
import { useTodayStore } from '@/stores/today'

const router = useRouter()
const board = useBoardStore()
const admin = useProjectAdminStore()
const comments = useCommentsStore()
const failures = useFailuresStore()
const today = useTodayStore()
const { list, retrying } = storeToRefs(failures)
const pausedReason = usePausedReason()

// A live region of its own, there before anything fails, so that each one is read out once.
const announcement = ref('')
watch(list, (next, previous) => {
  const said = new Set(previous.map((failure) => failure.message))
  const fresh = next.filter((failure) => !said.has(failure.message))
  if (fresh.length) announcement.value = fresh.map((failure) => failure.message).join(' ')
})

const isAtRisk = computed(
  () =>
    list.value.length > 0 ||
    board.isWriting ||
    admin.isWriting ||
    today.isWriting ||
    comments.isWriting,
)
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

const RETRYABLE: ReadonlySet<Failure['kind']> = new Set([
  'add',
  'comment',
  'pin',
  'new-project',
  'new-column',
])

function canRetry({ kind }: Failure): boolean {
  return RETRYABLE.has(kind)
}

/** The card to offer opening, for a failure that is about one that exists. */
function cardOf(failure: Failure): { projectId: string; cardId: string } | null {
  if (failure.kind === 'save') return { projectId: failure.projectId, cardId: failure.card.id }
  if (failure.kind === 'card' || failure.kind === 'comment' || failure.kind === 'pin')
    return failure
  return null
}

/** The board to offer opening, for a failure about a project or something not yet in it. */
function boardOf(failure: Failure): string | null {
  const isOfBoard =
    failure.kind === 'add' || failure.kind === 'project' || failure.kind === 'new-column'
  return isOfBoard ? failure.projectId : null
}

async function retry(failure: Failure): Promise<void> {
  if (await failures.retry(failure.key)) announcement.value = 'Saved.'
}

function openCard({ projectId, cardId }: { projectId: string; cardId: string }): void {
  router.push({ path: `/projects/${projectId}`, query: { card: cardId } }).catch(() => undefined)
}

function open(path: string): void {
  router.push(path).catch(() => undefined)
}

const rows = computed(() =>
  list.value.map((failure) => ({ failure, card: cardOf(failure), boardId: boardOf(failure) })),
)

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
      <li v-for="{ failure, card, boardId } in rows" :key="failure.key" class="py-1">
        <p class="wrap-anywhere">{{ failure.message }}</p>
        <details v-if="failure.kind === 'comment'">
          <summary class="min-h-11 content-center underline">What you typed</summary>
          <p class="whitespace-pre-wrap wrap-anywhere">{{ failure.body }}</p>
        </details>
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
          <button v-if="card" type="button" :class="BUTTON" @click="openCard(card)">
            Open card
          </button>
          <button
            v-if="boardId"
            type="button"
            :class="BUTTON"
            @click="open(`/projects/${boardId}`)"
          >
            Open board
          </button>
          <button
            v-if="failure.kind === 'order'"
            type="button"
            :class="BUTTON"
            @click="open('/today')"
          >
            Open Today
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
