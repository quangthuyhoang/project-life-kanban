<script setup lang="ts">
// The board header's project controls: the archived notice with Restore, and the owner's "Columns"
// and "Settings" sheets. Part of BoardView; talks to the stores so the sheets don't have to.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import ColumnsSheet from '@/components/ColumnsSheet.vue'
import ProjectSettingsSheet from '@/components/ProjectSettingsSheet.vue'
import { usePausedReason } from '@/composables/usePausedReason'
import { columnProblemKey, type ColumnArea } from '@/lib/columnForm'
import { useBoardStore } from '@/stores/board'
import { useProjectAdminStore, type AdminResult } from '@/stores/projectAdmin'
import type { ColumnCategory, ColumnUpdate, ProjectUpdate } from '@/api/types'

const props = defineProps<{ projectId: string; pausedNoticeId: string }>()

const router = useRouter()
const board = useBoardStore()
const admin = useProjectAdminStore()
const { state, cardsByColumn } = storeToRefs(board)
const { project, columns } = storeToRefs(admin)
const pausedReason = usePausedReason()

const isOwner = computed(() => state.value.status === 'ready' && state.value.role === 'owner')
const isArchived = computed(() => project.value !== null && project.value.archived_at !== null)
const isBlocked = computed(() => pausedReason.value !== null || isArchived.value)
const blockedNoticeId = computed(() => (isBlocked.value ? props.pausedNoticeId : undefined))
const cardCounts = computed(
  () => new Map([...cardsByColumn.value].map(([id, cards]) => [id, cards.length])),
)

const openSheet = ref<'settings' | 'columns' | null>(null)
const busy = ref<ReadonlySet<string>>(new Set())
const problems = ref<ReadonlyMap<string, string>>(new Map())
/** A write that failed after its sheet was closed. */
const lateProblem = ref('')
const newName = ref('')
const newCategory = ref<ColumnCategory>('todo')
// Which board a late answer belongs to.
let session = 0

watch(
  () => props.projectId,
  () => {
    session += 1
    openSheet.value = null
    busy.value = new Set()
    problems.value = new Map()
    lateProblem.value = ''
    newName.value = ''
  },
)
// Leaving the board: a late answer must not navigate or speak.
onBeforeUnmount(() => (session += 1))
watch([isOwner, isArchived], ([owner, archived]) => {
  if (!owner || archived) openSheet.value = null
})

/** The loaded project's id; the route's may differ in case. */
const id = (): string => project.value?.id ?? props.projectId

function open(sheet: 'settings' | 'columns'): void {
  problems.value = new Map()
  lateProblem.value = ''
  openSheet.value = sheet
}

function close(isOpen: boolean): void {
  if (!isOpen) openSheet.value = null
}

/**
 * Runs one write for a control: no second one while it is on its way, and its failure is shown
 * there, or above the board if its sheet (if it has one) is closed by then. True when saved.
 */
async function run(
  key: string,
  sheet: 'settings' | 'columns' | null,
  write: () => Promise<AdminResult<unknown>>,
  { isRepeatable = false } = {},
): Promise<boolean> {
  if (!isRepeatable && busy.value.has(key)) return false
  const started = session
  busy.value = new Set([...busy.value, key])
  problems.value = new Map([...problems.value].filter(([other]) => other !== key))
  const result = await write()
  if (started !== session) return false
  busy.value = new Set([...busy.value].filter((other) => other !== key))
  if (result.status === 'failed') {
    if (openSheet.value === sheet) {
      problems.value = new Map([...problems.value, [key, result.message]])
    } else lateProblem.value = result.message
  }
  return result.status === 'saved'
}

function saveProject(changes: ProjectUpdate): void {
  run('save', 'settings', () => admin.updateProject(id(), changes)).catch(() => undefined)
}

async function archive(): Promise<void> {
  const isSaved = await run('archive', 'settings', () =>
    admin.updateProject(id(), { archived: true }),
  )
  if (!isSaved) return
  openSheet.value = null
  await router.push('/projects')
}

function restore(): void {
  run('restore', null, () => admin.updateProject(id(), { archived: false })).catch(() => undefined)
}

function changeColumn(columnId: string, area: ColumnArea, changes: ColumnUpdate): void {
  run(
    columnProblemKey(columnId, area),
    'columns',
    () => admin.updateColumn(id(), columnId, changes),
    // Each press is another move; they are sent in turn.
    { isRepeatable: area === 'order' },
  ).catch(() => undefined)
}

async function addColumn(): Promise<void> {
  const name = newName.value.trim()
  const isSaved = await run(columnProblemKey('new', 'add'), 'columns', () =>
    admin.createColumn(id(), { name, category: newCategory.value }),
  )
  if (isSaved && newName.value.trim() === name) newName.value = ''
}

const BUTTON = 'min-h-11 rounded-lg border border-neutral-400 px-4 disabled:opacity-50'
</script>

<template>
  <div
    v-if="isArchived"
    class="mt-2 rounded-lg bg-warning-surface p-3 dark:bg-warning-surface-dark"
  >
    <p :id="pausedReason ? undefined : pausedNoticeId" class="text-sm">
      This project is archived and read-only.
    </p>
    <button
      v-if="isOwner"
      type="button"
      :class="[BUTTON, 'mt-2']"
      :disabled="pausedReason !== null || busy.has('restore')"
      :aria-describedby="pausedReason ? pausedNoticeId : undefined"
      @click="restore"
    >
      {{ busy.has('restore') ? 'Restoring…' : 'Restore project' }}
    </button>
    <p
      v-if="problems.get('restore')"
      role="alert"
      class="mt-2 text-sm text-danger-text dark:text-danger-text-dark"
    >
      {{ problems.get('restore') }}
    </p>
  </div>
  <div v-if="isOwner && !isArchived" class="mt-2 flex shrink-0 gap-2">
    <button
      type="button"
      aria-haspopup="dialog"
      :class="BUTTON"
      :disabled="isBlocked"
      :aria-describedby="blockedNoticeId"
      @click="open('columns')"
    >
      Columns
    </button>
    <button
      type="button"
      aria-haspopup="dialog"
      :class="BUTTON"
      :disabled="isBlocked"
      :aria-describedby="blockedNoticeId"
      @click="open('settings')"
    >
      Project settings
    </button>
  </div>
  <div v-if="lateProblem" role="alert" class="mt-2 flex items-start justify-between gap-2">
    <p class="min-w-0 wrap-anywhere">{{ lateProblem }}</p>
    <button type="button" class="min-h-11 shrink-0 underline" @click="lateProblem = ''">
      Dismiss
    </button>
  </div>

  <!-- Mounted only while open, so each opening starts from what is there now. -->
  <template v-if="isOwner && project">
    <ProjectSettingsSheet
      v-if="openSheet === 'settings'"
      :open="true"
      :project="project"
      :paused-reason="pausedReason"
      :is-saving="busy.has('save')"
      :save-error="problems.get('save') ?? ''"
      :is-archiving="busy.has('archive')"
      :archive-error="problems.get('archive') ?? ''"
      @update:open="close"
      @save="saveProject"
      @archive="archive"
    />
    <ColumnsSheet
      v-if="openSheet === 'columns'"
      v-model:new-name="newName"
      v-model:new-category="newCategory"
      :open="true"
      :columns="columns"
      :card-counts="cardCounts"
      :paused-reason="pausedReason"
      :busy="busy"
      :problems="problems"
      @update:open="close"
      @rename="(id, name) => changeColumn(id, 'name', { name })"
      @move="(id, position) => changeColumn(id, 'order', { position })"
      @categorise="(id, category) => changeColumn(id, 'category', { category })"
      @add="addColumn"
    />
  </template>
</template>
