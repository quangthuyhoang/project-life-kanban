<script setup lang="ts">
// The card sheet: add a card, or read, edit, move and complete one. One BottomSheet whose content
// switches, so "Move to…" and the unsaved-changes question never stack a second dialog.
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue'
import BottomSheet from '@/components/BottomSheet.vue'
import CardDiscussion from '@/components/CardDiscussion.vue'
import CardAddForm from '@/components/CardAddForm.vue'
import CardFields from '@/components/CardFields.vue'
import CardMoveList from '@/components/CardMoveList.vue'
import CardProblem from '@/components/CardProblem.vue'
import CardReorder from '@/components/CardReorder.vue'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import TodayPinButton from '@/components/TodayPinButton.vue'
import { useCardThread } from '@/composables/useCardThread'
import { useDiscardQuestion } from '@/composables/useDiscardQuestion'
import type { CardDraft } from '@/lib/cardForm'
import { canMoveCard, roleAllows } from '@/lib/permissions'
import type { CardDetail, SheetProblem } from '@/composables/useCardSheet'
import type { BoardColumn } from '@/stores/board'
import type { MemberRole } from '@/api/types'

const props = defineProps<{
  /** Null while editing or reading a card. */
  addingTo: BoardColumn | null
  detail: CardDetail
  columns: readonly BoardColumn[]
  /** Where the open card is now, moves still on their way included. */
  columnId: string | null
  role: MemberRole | null
  pausedReason: string | null
  problem: SheetProblem | null
  notice: string
  isSaving: boolean
  isDirty: boolean
  addProblems: readonly string[]
  /** The board itself is gone: keep what is on screen readable. */
  isAccessLost: boolean
}>()
const isOpen = defineModel<boolean>('open', { required: true })
const newTitle = defineModel<string>('newTitle', { required: true })
const emit = defineEmits<{
  'update:draft': [draft: CardDraft]
  save: []
  move: [columnId: string]
  complete: []
  add: []
  retry: []
  discard: []
}>()

const id = useId()
const view = ref<'card' | 'move'>('card')
const moveButton = useTemplateRef<HTMLButtonElement>('moveButton')
const moveList = useTemplateRef<InstanceType<typeof CardMoveList>>('moveList')
const thread = useCardThread(() =>
  isOpen.value && !props.addingTo && props.detail.status === 'ready' ? props.detail.card.id : null,
)
const { isAsking: isAskingDiscard, mayClose } = useDiscardQuestion(
  () => props.isDirty || thread.isDirty.value,
)

watch(isOpen, () => {
  view.value = 'card'
  isAskingDiscard.value = false
})

const title = computed(() => {
  if (props.addingTo) return `Add to ${props.addingTo.name}`
  return view.value === 'move' ? 'Move to…' : 'Card'
})
const column = computed(() => props.columns.find((c) => c.id === props.columnId) ?? null)
const paused = computed(() =>
  props.pausedReason ? `Changes paused: ${props.pausedReason}.` : null,
)
const cannotEdit = computed(() => {
  if (props.isAccessLost) {
    return 'You no longer have access to this board. What you typed is still here to copy.'
  }
  if (paused.value) return paused.value
  return roleAllows(props.role, 'edit_card')
    ? null
    : 'Your role lets you read this card, not edit it.'
})

function canMoveTo(target: BoardColumn): boolean {
  const source = column.value
  return source !== null && canMoveCard(props.role, source.category, target.category)
}

const moveRefusal = computed(() =>
  column.value?.category === 'pending_approval'
    ? 'Only an approver or owner can move a card out of Pending approval.'
    : 'Your role does not allow moving this card.',
)
const cannotMove = computed(() => {
  // One explanation for everything, not a second one about roles and columns.
  if (props.isAccessLost) return cannotEdit.value
  if (paused.value) return paused.value
  const targets = props.columns.filter((c) => c.id !== props.columnId)
  return targets.some(canMoveTo) ? null : moveRefusal.value
})

const doneColumn = computed(() => props.columns.find((c) => c.category === 'done') ?? null)
const isDone = computed(() => column.value?.category === 'done')
const cannotComplete = computed(() => {
  if (props.isAccessLost) return cannotEdit.value
  if (paused.value) return paused.value
  if (!doneColumn.value) return 'This project has no Done column.'
  return canMoveTo(doneColumn.value) ? null : moveRefusal.value
})

/** Whether the sheet may close now; otherwise it goes back a step or asks first. */
function requestClose(): boolean {
  if (view.value === 'move') {
    backToCard()
    return false
  }
  return mayClose()
}

function discard(): void {
  isAskingDiscard.value = false
  thread.discard()
  emit('discard')
  isOpen.value = false
}

function showColumns(): void {
  view.value = 'move'
  nextTick(() => {
    const list: unknown = moveList.value?.$el
    if (list instanceof HTMLElement) list.querySelector<HTMLElement>('button:enabled')?.focus()
  }).catch(() => undefined)
}

function backToCard(): void {
  view.value = 'card'
  nextTick(() => moveButton.value?.focus()).catch(() => undefined)
}

function isMoveAllowed(target: BoardColumn): boolean {
  return props.pausedReason === null && canMoveTo(target)
}

function choose(target: BoardColumn): void {
  backToCard()
  emit('move', target.id)
}

defineExpose({ requestClose })

const BUTTON = 'min-h-11 rounded-lg border border-neutral-400 px-4 disabled:opacity-50'
const PRIMARY =
  'min-h-11 rounded-lg bg-accent px-4 font-semibold text-white disabled:opacity-50 dark:bg-accent-dark dark:text-neutral-900'
const HINT = 'text-sm text-neutral-700 dark:text-neutral-300'
</script>

<template>
  <BottomSheet v-model:open="isOpen" :title="title" :before-close="requestClose">
    <CardAddForm
      v-if="addingTo"
      v-model="newTitle"
      :paused="paused"
      :problems="addProblems"
      @add="emit('add')"
    />
    <p v-else-if="detail.status === 'loading'" role="status">Loading card…</p>
    <div v-else-if="detail.status === 'error'" role="alert" class="flex flex-col gap-3">
      <p>Could not load this card.</p>
      <button type="button" :class="BUTTON" @click="emit('retry')">Retry</button>
    </div>
    <p v-else-if="detail.status === 'missing'" role="status">
      This card doesn’t exist, or you don’t have access to it.
    </p>

    <CardMoveList
      v-else-if="view === 'move'"
      ref="moveList"
      :columns="columns"
      :current-id="columnId"
      :is-allowed="isMoveAllowed"
      @choose="choose"
    />

    <div v-else class="flex flex-col gap-4">
      <p v-if="column" :class="HINT">
        In <strong class="wrap-anywhere">{{ column.name }}</strong>
      </p>
      <TodayPinButton
        v-if="!isAccessLost"
        :card-id="detail.card.id"
        :project-id="detail.card.project_id"
        :title="detail.card.title"
        :event-start-at="detail.card.source === 'gcal' ? detail.card.start_at : null"
        :paused-reason="pausedReason"
      />
      <CardReorder
        v-if="!isAccessLost"
        :card-id="detail.card.id"
        :project-id="detail.card.project_id"
        :role="role"
        :paused-reason="pausedReason"
      />
      <div class="flex flex-col gap-2">
        <div class="flex gap-2">
          <button
            ref="moveButton"
            type="button"
            :class="[BUTTON, 'flex-1']"
            :disabled="cannotMove !== null"
            :aria-describedby="cannotMove ? `${id}-move` : undefined"
            @click="showColumns"
          >
            Move to…
          </button>
          <button
            v-if="!isDone"
            type="button"
            :class="[BUTTON, 'flex-1']"
            :disabled="cannotComplete !== null"
            :aria-describedby="cannotComplete ? `${id}-complete` : undefined"
            @click="emit('complete')"
          >
            Complete
          </button>
        </div>
        <p v-if="cannotMove && cannotMove !== cannotEdit" :id="`${id}-move`" :class="HINT">
          {{ cannotMove }}
        </p>
        <p
          v-if="!isDone && cannotComplete && cannotComplete !== cannotMove"
          :id="`${id}-complete`"
          :class="HINT"
        >
          {{ cannotComplete }}
        </p>
        <CardProblem
          v-if="problem && problem.area !== 'save'"
          :problem="problem"
          :has-typed-text="isDirty"
          :can-save="cannotEdit === null"
        />
      </div>
      <p v-if="cannotEdit" :id="cannotMove === cannotEdit ? `${id}-move` : undefined" :class="HINT">
        {{ cannotEdit }}
      </p>
      <form :id="`${id}-form`" @submit.prevent="emit('save')">
        <CardFields
          :model-value="detail.draft"
          :members="detail.members"
          :is-read-only="cannotEdit !== null"
          @update:model-value="emit('update:draft', $event)"
        />
      </form>
      <CardDiscussion
        :key="detail.card.id"
        :card="detail.card"
        :read-only-reason="isAccessLost || paused ? cannotEdit : null"
      />
    </div>

    <template
      v-if="isAskingDiscard || (!addingTo && detail.status === 'ready' && view === 'card')"
      #footer
    >
      <!-- Shown with the question too: it must not be answered without knowing a save failed. -->
      <CardProblem
        v-if="problem?.area === 'save'"
        class="mb-2"
        :problem="problem"
        :has-typed-text="isDirty"
        :can-save="cannotEdit === null"
      />
      <!-- As above: a comment that was not posted is part of what would be discarded. -->
      <p
        v-if="isAskingDiscard && thread.problem.value"
        role="alert"
        class="mb-2 text-sm text-danger-text dark:text-danger-text-dark"
      >
        {{ thread.problem.value }}
      </p>
      <DiscardQuestion v-if="isAskingDiscard" @keep="isAskingDiscard = false" @discard="discard" />
      <div v-else class="flex flex-col gap-2">
        <p role="status" class="text-sm empty:hidden">{{ notice }}</p>
        <button
          type="submit"
          :form="`${id}-form`"
          :class="PRIMARY"
          :disabled="cannotEdit !== null || !isDirty || isSaving"
        >
          {{ isSaving ? 'Saving…' : 'Save' }}
        </button>
      </div>
    </template>
  </BottomSheet>
</template>
