<script setup lang="ts">
// The card form's fields. Read-only fields stay readable and selectable; the rest are disabled.
import { computed, ref, useId } from 'vue'
import CardNotes from '@/components/CardNotesLazy'
import { TITLE_MAX_LENGTH, type CardDraft } from '@/lib/cardForm'
import { priorityLabel } from '@/lib/priority'
import type { Member } from '@/stores/board'

const props = defineProps<{ members: readonly Member[]; isReadOnly: boolean }>()
const draft = defineModel<CardDraft>({ required: true })

const id = useId()
// Decided once, so typing into empty notes does not turn them into the preview.
const isEditingNotes = ref(draft.value.notes === '')
const isUnknownAssignee = computed(
  () =>
    draft.value.assigneeId !== '' &&
    !props.members.some((member) => member.userId === draft.value.assigneeId),
)

function set(changes: Partial<CardDraft>): void {
  draft.value = { ...draft.value, ...changes }
}

function textOf(event: Event): string {
  const { target } = event
  return target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
    ? target.value
    : ''
}

function setDate(event: Event): void {
  const dueDate = textOf(event)
  set(dueDate ? { dueDate } : { dueDate, dueTime: '' })
}

const PRIORITIES = [0, 1, 2, 3] as const
const FIELD =
  'min-h-11 w-full min-w-0 rounded-lg border border-neutral-400 bg-white px-3 text-base disabled:opacity-70 dark:border-neutral-500 dark:bg-neutral-900'
</script>

<template>
  <div class="flex flex-col gap-4">
    <div class="flex flex-col gap-1">
      <label :for="`${id}-title`" class="text-sm font-semibold">Title</label>
      <input
        :id="`${id}-title`"
        type="text"
        :class="FIELD"
        :value="draft.title"
        :maxlength="TITLE_MAX_LENGTH"
        :readonly="isReadOnly"
        @input="set({ title: textOf($event) })"
      />
    </div>

    <div class="flex flex-col gap-1">
      <div class="flex items-center justify-between gap-2">
        <label :for="`${id}-notes`" class="text-sm font-semibold">Notes</label>
        <button
          v-if="draft.notes !== ''"
          type="button"
          class="min-h-11 px-2 text-sm text-accent underline dark:text-accent-dark"
          @click="isEditingNotes = !isEditingNotes"
        >
          {{ isEditingNotes ? 'Preview notes' : isReadOnly ? 'Plain text' : 'Edit notes' }}
        </button>
      </div>
      <textarea
        v-if="isEditingNotes || draft.notes === ''"
        :id="`${id}-notes`"
        rows="5"
        :class="[FIELD, 'py-2']"
        :value="draft.notes"
        :readonly="isReadOnly"
        @input="set({ notes: textOf($event) })"
        @focus="isEditingNotes = true"
      ></textarea>
      <CardNotes v-else :source="draft.notes" />
    </div>

    <div class="flex gap-2">
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <label :for="`${id}-date`" class="text-sm font-semibold">Due date</label>
        <input
          :id="`${id}-date`"
          type="date"
          :class="FIELD"
          :value="draft.dueDate"
          :disabled="isReadOnly"
          @input="setDate"
        />
      </div>
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <label :for="`${id}-time`" class="text-sm font-semibold">Due time (optional)</label>
        <input
          :id="`${id}-time`"
          type="time"
          :class="FIELD"
          :value="draft.dueTime"
          :disabled="isReadOnly || draft.dueDate === ''"
          @input="set({ dueTime: textOf($event) })"
        />
      </div>
    </div>
    <button
      v-if="draft.dueDate !== '' && !isReadOnly"
      type="button"
      class="-mt-2 min-h-11 self-start text-sm text-accent underline dark:text-accent-dark"
      @click="set({ dueDate: '', dueTime: '' })"
    >
      Remove due date
    </button>

    <div class="flex flex-col gap-1">
      <label :for="`${id}-priority`" class="text-sm font-semibold">Priority</label>
      <select
        :id="`${id}-priority`"
        :class="FIELD"
        :value="draft.priority"
        :disabled="isReadOnly"
        @change="set({ priority: Number(textOf($event)) })"
      >
        <option v-for="priority in PRIORITIES" :key="priority" :value="priority">
          {{ priorityLabel(priority) ?? 'None' }}
        </option>
      </select>
    </div>

    <div class="flex flex-col gap-1">
      <label :for="`${id}-assignee`" class="text-sm font-semibold">Assignee</label>
      <select
        :id="`${id}-assignee`"
        :class="FIELD"
        :value="draft.assigneeId"
        :disabled="isReadOnly"
        @change="set({ assigneeId: textOf($event) })"
      >
        <option value="">Nobody</option>
        <option v-for="member in members" :key="member.userId" :value="member.userId">
          {{ member.name }}
        </option>
        <option v-if="isUnknownAssignee" :value="draft.assigneeId">Former member</option>
      </select>
    </div>

    <label class="flex min-h-11 items-center gap-2 font-semibold">
      <input
        type="checkbox"
        class="size-5"
        :checked="draft.isCritical"
        :disabled="isReadOnly"
        @change="set({ isCritical: !draft.isCritical })"
      />
      Critical
    </label>
    <div v-if="draft.isCritical" class="-mt-2 flex flex-col gap-1">
      <label :for="`${id}-reason`" class="text-sm font-semibold">Why is it critical?</label>
      <input
        :id="`${id}-reason`"
        type="text"
        :class="FIELD"
        :value="draft.criticalReason"
        :readonly="isReadOnly"
        @input="set({ criticalReason: textOf($event) })"
      />
    </div>
  </div>
</template>
