<script setup lang="ts">
// A card's comments, oldest first, with the box to add one and the editor for one's own. What is
// typed lives in the comments store, so it survives the sheet switching its content.
import { computed, nextTick, useId, useTemplateRef, watch } from 'vue'
import CardNotes from '@/components/CardNotesLazy'
import { useNow } from '@/composables/useNow'
import { useRefreshOnResume } from '@/composables/useRefreshOnResume'
import { useTimezone } from '@/composables/useTimezone'
import { formatMoment } from '@/lib/dates'
import { personName } from '@/lib/people'
import { useAuthStore } from '@/stores/auth'
import {
  COMMENT_MAX_LENGTH,
  commentLength,
  isSendable,
  useCommentsStore,
  type ShownComment,
} from '@/stores/comments'
import { useMeStore } from '@/stores/me'

const props = defineProps<{
  cardId: string
  projectId: string
  cardTitle: string
  /** Why nothing can be written here now, as a sentence; null when it can. */
  readOnlyReason: string | null
}>()

const id = useId()
const auth = useAuthStore()
const me = useMeStore()
const store = useCommentsStore()
const timezone = useTimezone()
const now = useNow()
const input = useTemplateRef<HTMLTextAreaElement>('input')

const thread = computed(() => store.thread(props.cardId))
const box = computed(() => store.box(props.cardId))
const card = computed(() => ({
  projectId: props.projectId,
  cardId: props.cardId,
  title: props.cardTitle,
}))

function nameOf(comment: ShownComment): string {
  if (comment.author_type === 'claude') return 'Claude'
  const isMine = comment.author_id !== null && comment.author_id === auth.user?.id
  const myName = me.state.status === 'ready' ? me.state.data.display_name : ''
  const name = comment.profiles?.display_name ?? (isMine ? myName || 'You' : undefined)
  return personName(comment.author_id, name)
}

const rows = computed(() =>
  store.comments(props.cardId).map((comment) => {
    const edit = box.value.edits.get(comment.id) ?? null
    const isOwnNote =
      comment.author_type === 'user' &&
      comment.kind === 'note' &&
      comment.author_id === auth.user?.id
    return {
      comment,
      edit,
      name: nameOf(comment),
      when: formatMoment(comment.created_at, timezone.value, now.value) ?? '',
      // Deleting an account also touches its comments, so there "updated" says nothing.
      isEdited:
        comment.author_id !== null &&
        Date.parse(comment.updated_at) > Date.parse(comment.created_at),
      canEdit: isOwnNote && !comment.isSending && props.readOnlyReason === null,
      // Saving would replace a change made since the editor was opened.
      isChangedSince: edit !== null && !comment.isSending && comment.body !== edit.base,
    }
  }),
)

function problemOf(text: string): string | null {
  const length = commentLength(text)
  if (length <= COMMENT_MAX_LENGTH) return null
  return `A comment can be at most ${COMMENT_MAX_LENGTH} characters. This is ${length}.`
}

function canSend(text: string): boolean {
  return props.readOnlyReason === null && isSendable(text)
}

function textOf(event: Event): string {
  return event.target instanceof HTMLTextAreaElement ? event.target.value : ''
}

function post(): void {
  if (!canSend(box.value.text)) return
  store.post(card.value).catch(() => undefined)
  // The button turns off with the empty box; don't leave the focus nowhere.
  input.value?.focus()
}

function save(commentId: string, text: string): void {
  if (!canSend(text)) return
  store.saveEdit(card.value, commentId).catch(() => undefined)
  focusEditButton(commentId)
}

function edit(comment: ShownComment): void {
  store.startEdit(props.cardId, comment)
  nextTick(() => document.getElementById(`${id}-edit-${comment.id}`)?.focus()).catch(
    () => undefined,
  )
}

function cancel(commentId: string): void {
  store.cancelEdit(props.cardId, commentId)
  focusEditButton(commentId)
}

function focusEditButton(commentId: string): void {
  nextTick(() => document.getElementById(`${id}-open-${commentId}`)?.focus()).catch(() => undefined)
}

function load(): void {
  store.load(props.cardId).catch(() => undefined)
}
watch(() => props.cardId, load, { immediate: true })
useRefreshOnResume(() => store.load(props.cardId))

const FIELD =
  'w-full min-w-0 rounded-lg border border-neutral-400 bg-white px-3 py-2 text-base dark:border-neutral-500 dark:bg-neutral-900'
const BUTTON = 'min-h-11 rounded-lg border border-neutral-400 px-4 disabled:opacity-50'
const HINT = 'text-sm text-neutral-700 dark:text-neutral-300'
const ERROR = 'text-sm text-danger-text dark:text-danger-text-dark'
</script>

<template>
  <div class="flex flex-col gap-3">
    <p v-if="thread.status === 'loading'" role="status">Loading comments…</p>
    <div v-else-if="thread.status === 'error'" role="alert" class="flex flex-col items-start gap-2">
      <p>Could not load the comments.</p>
      <button type="button" :class="BUTTON" @click="store.retry(cardId)">Retry</button>
    </div>
    <p v-else-if="rows.length === 0" :class="HINT">No comments yet.</p>

    <!-- role="list": Safari drops list semantics once the markers are styled away. -->
    <ol v-if="rows.length" role="list" class="divide-y divide-neutral-300 dark:divide-neutral-700">
      <li v-for="row in rows" :key="row.comment.id" class="py-2">
        <p :class="HINT">
          <strong class="wrap-anywhere">{{ row.name }}</strong> ·
          <span v-if="row.comment.isSending" role="status">Sending…</span>
          <template v-else>
            <time :datetime="row.comment.created_at">{{ row.when }}</time>
            <span v-if="row.isEdited"> · edited</span>
          </template>
        </p>
        <form
          v-if="row.edit"
          class="mt-1 flex flex-col gap-2"
          @submit.prevent="save(row.comment.id, row.edit.text)"
        >
          <label :for="`${id}-edit-${row.comment.id}`" class="sr-only">Edit your comment</label>
          <textarea
            :id="`${id}-edit-${row.comment.id}`"
            rows="3"
            :class="FIELD"
            :value="row.edit.text"
            :readonly="readOnlyReason !== null"
            @input="store.typeEdit(cardId, row.comment.id, textOf($event))"
          ></textarea>
          <p v-if="row.edit.error" role="alert" :class="ERROR">{{ row.edit.error }}</p>
          <p v-if="problemOf(row.edit.text)" role="alert" :class="ERROR">
            {{ problemOf(row.edit.text) }}
          </p>
          <div v-if="row.isChangedSince" role="alert" :class="ERROR">
            <p>This comment was changed somewhere else. Saving replaces this with yours:</p>
            <p class="whitespace-pre-wrap wrap-anywhere">{{ row.comment.body }}</p>
          </div>
          <div class="flex gap-2">
            <button type="submit" :class="BUTTON" :disabled="!canSend(row.edit.text)">
              Save comment
            </button>
            <button type="button" :class="BUTTON" @click="cancel(row.comment.id)">
              Cancel edit
            </button>
          </div>
        </form>
        <template v-else>
          <CardNotes :source="row.comment.body" />
          <button
            v-if="row.canEdit"
            :id="`${id}-open-${row.comment.id}`"
            type="button"
            class="min-h-11 min-w-11 text-sm text-accent underline dark:text-accent-dark"
            @click="edit(row.comment)"
          >
            Edit
          </button>
        </template>
      </li>
    </ol>

    <form class="flex flex-col items-start gap-2" @submit.prevent="post">
      <label :for="`${id}-new`" class="text-sm font-semibold">Add a comment</label>
      <textarea
        :id="`${id}-new`"
        ref="input"
        rows="2"
        :class="FIELD"
        :value="box.text"
        :readonly="readOnlyReason !== null"
        :aria-describedby="readOnlyReason ? `${id}-off` : undefined"
        @input="store.type(cardId, textOf($event))"
      ></textarea>
      <p v-if="readOnlyReason" :id="`${id}-off`" :class="HINT">{{ readOnlyReason }}</p>
      <p v-if="box.error" role="alert" :class="ERROR">{{ box.error }}</p>
      <p v-if="problemOf(box.text)" role="alert" :class="ERROR">{{ problemOf(box.text) }}</p>
      <button type="submit" :class="BUTTON" :disabled="!canSend(box.text)">Post comment</button>
    </form>
  </div>
</template>
