<script setup lang="ts">
// The one place columns are managed: rename, set the category, move up or down, and add.
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue'
import BottomSheet from '@/components/BottomSheet.vue'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import { useDiscardQuestion } from '@/composables/useDiscardQuestion'
import { CATEGORY_IDS, COLUMN_CATEGORIES, toColumnCategory } from '@/lib/columnCategories'
import { COLUMN_NAME_MAX_LENGTH, columnProblemKey, type ColumnArea } from '@/lib/columnForm'
import type { ColumnCategory } from '@/api/types'
import type { BoardColumn } from '@/stores/board'

const props = defineProps<{
  columns: readonly BoardColumn[]
  cardCounts: ReadonlyMap<string, number>
  pausedReason: string | null
  /** A save is taking longer than a moment. */
  isSaving: boolean
  /** Writes on their way and failed ones, by columnProblemKey(). */
  busy: ReadonlySet<string>
  problems: ReadonlyMap<string, string>
}>()
const isOpen = defineModel<boolean>('open', { required: true })
const newName = defineModel<string>('newName', { required: true })
const newCategory = defineModel<ColumnCategory>('newCategory', { required: true })
const emit = defineEmits<{
  rename: [columnId: string, name: string]
  /** Put the column right after `afterId`, or first. */
  move: [columnId: string, afterId: string | null]
  categorise: [columnId: string, category: ColumnCategory]
  add: []
}>()

const id = useId()
const list = useTemplateRef<HTMLElement>('list')
/** Names being typed, by column; a column without one shows its own. */
const names = ref<Readonly<Record<string, string>>>({})
/** A change to or from Done waiting for a yes. */
const asking = ref<{ columnId: string; category: ColumnCategory } | null>(null)
/** Chosen but not yet answered, so the list shows it. */
const chosen = ref<Readonly<Record<string, ColumnCategory>>>({})
const announcement = ref('')

const isPaused = computed(() => props.pausedReason !== null)
const isAdding = computed(() => props.busy.has(columnProblemKey('new', 'add')))
const cannotAdd = computed(() => isPaused.value || isAdding.value || !newName.value.trim())

// Once a category write is answered, the column itself says what it is.
watch(
  () => props.busy,
  (busy) => {
    chosen.value = Object.fromEntries(
      Object.entries(chosen.value).filter(([columnId]) =>
        busy.has(columnProblemKey(columnId, 'category')),
      ),
    )
  },
)

// A saved (or retyped) name needs no draft any more.
watch([() => props.columns, () => props.busy], ([columns, busy]) => {
  names.value = Object.fromEntries(
    Object.entries(names.value).filter(([columnId, name]) => {
      if (busy.has(columnProblemKey(columnId, 'name'))) return true
      return columns.find((column) => column.id === columnId)?.name !== name.trim()
    }),
  )
})

function nameOf(column: BoardColumn): string {
  return names.value[column.id] ?? column.name
}

function typeName(column: BoardColumn, event: Event): void {
  if (!(event.target instanceof HTMLInputElement)) return
  names.value = { ...names.value, [column.id]: event.target.value }
}

// What would be gone with the sheet: a name typed and not sent, for a column there or to come. A
// rename on its way already shows as the column's name.
const isDirty = computed(
  () =>
    (!isAdding.value && newName.value.trim() !== '') ||
    props.columns.some((column) => {
      const typed = names.value[column.id]
      return typed !== undefined && typed.trim() !== column.name
    }),
)
const { isAsking: isAskingDiscard, mayClose } = useDiscardQuestion(() => isDirty.value)

function discard(): void {
  newName.value = ''
  isOpen.value = false
}

function cannotRename(column: BoardColumn): boolean {
  const name = nameOf(column).trim()
  return (
    isPaused.value ||
    props.busy.has(columnProblemKey(column.id, 'name')) ||
    name === '' ||
    name === column.name
  )
}

function rename(column: BoardColumn): void {
  if (!cannotRename(column)) emit('rename', column.id, nameOf(column).trim())
}

/** Moves a column one place; -1 is up. */
function move(column: BoardColumn, index: number, step: -1 | 1): void {
  const target = index + step
  if (isPaused.value || target < 0 || target >= props.columns.length) return
  const others = props.columns.filter((other) => other.id !== column.id)
  emit('move', column.id, others[target - 1]?.id ?? null)
  announcement.value = `${column.name} moved to position ${target + 1} of ${props.columns.length}.`
  // Moving the row in the page drops focus: put it back on the button that was used.
  nextTick(() => {
    const selector = `[data-column="${column.id}"][data-step="${step}"]`
    list.value?.querySelector<HTMLElement>(selector)?.focus()
  }).catch(() => undefined)
}

function send(columnId: string, category: ColumnCategory): void {
  chosen.value = { ...chosen.value, [columnId]: category }
  emit('categorise', columnId, category)
}

function choose(column: BoardColumn, event: Event): void {
  const select = event.target
  if (!(select instanceof HTMLSelectElement)) return
  const category = toColumnCategory(select.value)
  const isBusy = props.busy.has(columnProblemKey(column.id, 'category'))
  if (category === null || isPaused.value || isBusy) {
    select.value = chosen.value[column.id] ?? column.category
    return
  }
  asking.value = null
  if (category === column.category) return
  if (category === 'done' || column.category === 'done') {
    asking.value = { columnId: column.id, category }
    nextTick(() => {
      list.value?.querySelector<HTMLElement>('[data-keep]')?.focus()
    }).catch(() => undefined)
  } else send(column.id, category)
}

function answer(column: BoardColumn, isYes: boolean): void {
  const question = asking.value
  if (question?.columnId !== column.id || (isYes && isPaused.value)) return
  asking.value = null
  if (isYes) send(column.id, question.category)
  nextTick(() => {
    list.value?.querySelector<HTMLElement>(`select[data-column="${column.id}"]`)?.focus()
  }).catch(() => undefined)
}

function shownCategory(column: BoardColumn): ColumnCategory {
  if (asking.value?.columnId === column.id) return asking.value.category
  return chosen.value[column.id] ?? column.category
}

function consequence(column: BoardColumn, category: ColumnCategory): string {
  const count = props.cardCounts.get(column.id) ?? 0
  const cards = `${count} ${count === 1 ? 'card' : 'cards'}`
  return category === 'done'
    ? `Its ${cards} will be marked completed.`
    : `Its ${cards} will be reopened.`
}

function problem(columnId: string, area: ColumnArea): string | undefined {
  return props.problems.get(columnProblemKey(columnId, area))
}

/** Whether the sheet may close now; otherwise it goes back a step or asks first. */
function requestClose(): boolean {
  if (asking.value === null) return mayClose()
  asking.value = null
  return false
}

defineExpose({ requestClose })

const BUTTON =
  'min-h-11 min-w-11 shrink-0 rounded-lg border border-neutral-400 px-3 disabled:opacity-50 aria-disabled:opacity-50'
const PRIMARY =
  'min-h-11 rounded-lg bg-accent px-4 font-semibold text-white disabled:opacity-50 dark:bg-accent-dark dark:text-neutral-900'
const INPUT =
  'min-h-11 w-full min-w-0 rounded-lg border border-neutral-400 bg-white px-3 text-base dark:bg-neutral-900'
const HINT = 'text-sm text-neutral-700 dark:text-neutral-300'
const ERROR = 'text-sm text-danger-text dark:text-danger-text-dark'
</script>

<template>
  <BottomSheet v-model:open="isOpen" title="Columns" :before-close="requestClose">
    <p v-if="pausedReason" :id="`${id}-paused`" class="mb-2 text-sm">
      Changes paused: {{ pausedReason }}.
    </p>
    <p role="status" class="sr-only">{{ announcement }}</p>
    <p v-if="isSaving" role="status" class="mb-2 text-sm">Saving changes…</p>
    <ol ref="list" class="flex flex-col gap-3">
      <li
        v-for="(column, index) in columns"
        :key="column.id"
        class="flex flex-col gap-2 rounded-lg border border-neutral-300 p-2 dark:border-neutral-700"
      >
        <form class="flex gap-2" @submit.prevent="rename(column)">
          <input
            type="text"
            autocomplete="off"
            :aria-label="`Name of column ${column.name}`"
            :maxlength="COLUMN_NAME_MAX_LENGTH"
            :readonly="isPaused"
            :value="nameOf(column)"
            :class="INPUT"
            @input="typeName(column, $event)"
          />
          <button
            type="submit"
            :class="BUTTON"
            :aria-label="`Rename column ${column.name}`"
            :aria-describedby="pausedReason ? `${id}-paused` : undefined"
            :disabled="cannotRename(column)"
          >
            Rename
          </button>
        </form>
        <p v-if="problem(column.id, 'name')" role="alert" :class="ERROR">
          {{ problem(column.id, 'name') }}
        </p>

        <div class="flex gap-2">
          <select
            :data-column="column.id"
            :aria-label="`Category of ${column.name}`"
            :aria-describedby="`${id}-hint-${column.id}`"
            :aria-busy="busy.has(columnProblemKey(column.id, 'category'))"
            :disabled="isPaused"
            :value="shownCategory(column)"
            :class="INPUT"
            @change="choose(column, $event)"
          >
            <option v-for="category in CATEGORY_IDS" :key="category" :value="category">
              {{ COLUMN_CATEGORIES[category].label }}
            </option>
          </select>
          <button
            v-for="step in [-1, 1] as const"
            :key="step"
            type="button"
            :class="BUTTON"
            :data-column="column.id"
            :data-step="step"
            :aria-label="`Move ${column.name} ${step === -1 ? 'up' : 'down'}`"
            :aria-describedby="pausedReason ? `${id}-paused` : undefined"
            :disabled="isPaused"
            :aria-disabled="index + step < 0 || index + step >= columns.length"
            @click="move(column, index, step)"
          >
            <span aria-hidden="true">{{ step === -1 ? '↑' : '↓' }}</span>
          </button>
        </div>
        <p v-if="problem(column.id, 'order')" role="alert" :class="ERROR">
          {{ problem(column.id, 'order') }}
        </p>
        <p :id="`${id}-hint-${column.id}`" :class="HINT">
          {{ COLUMN_CATEGORIES[shownCategory(column)].hint }}
        </p>
        <div
          v-if="asking?.columnId === column.id"
          role="alertdialog"
          :aria-labelledby="`${id}-ask`"
          class="rounded-lg bg-warning-surface p-3 dark:bg-warning-surface-dark"
        >
          <p :id="`${id}-ask`" class="text-sm font-semibold">
            {{ consequence(column, asking.category) }} Change the category?
          </p>
          <div class="mt-2 flex gap-2">
            <button
              data-keep
              type="button"
              :class="[BUTTON, 'flex-1']"
              @click="answer(column, false)"
            >
              Cancel
            </button>
            <button
              type="button"
              :class="[PRIMARY, 'flex-1']"
              :disabled="isPaused"
              @click="answer(column, true)"
            >
              Change
            </button>
          </div>
        </div>
        <p v-if="problem(column.id, 'category')" role="alert" :class="ERROR">
          {{ problem(column.id, 'category') }}
        </p>
      </li>
    </ol>

    <form class="mt-4 flex flex-col gap-2" @submit.prevent="!cannotAdd && emit('add')">
      <h3 class="font-semibold">Add a column</h3>
      <label :for="`${id}-new-name`" class="text-sm font-semibold">New column name</label>
      <input
        :id="`${id}-new-name`"
        v-model="newName"
        type="text"
        autocomplete="off"
        :maxlength="COLUMN_NAME_MAX_LENGTH"
        :readonly="isPaused || isAdding"
        :class="INPUT"
      />
      <label :for="`${id}-new-category`" class="text-sm font-semibold">New column category</label>
      <select
        :id="`${id}-new-category`"
        v-model="newCategory"
        :disabled="isPaused || isAdding"
        :class="INPUT"
      >
        <option v-for="category in CATEGORY_IDS" :key="category" :value="category">
          {{ COLUMN_CATEGORIES[category].label }}
        </option>
      </select>
      <p :class="HINT">{{ COLUMN_CATEGORIES[newCategory].hint }}</p>
      <p v-if="problem('new', 'add')" role="alert" :class="ERROR">{{ problem('new', 'add') }}</p>
      <button
        type="submit"
        :class="PRIMARY"
        :disabled="cannotAdd"
        :aria-describedby="pausedReason ? `${id}-paused` : undefined"
      >
        {{ isAdding ? 'Adding…' : 'Add column' }}
      </button>
    </form>

    <template v-if="isAskingDiscard" #footer>
      <DiscardQuestion @keep="isAskingDiscard = false" @discard="discard" />
    </template>
  </BottomSheet>
</template>
