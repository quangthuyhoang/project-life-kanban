<script setup lang="ts">
// The board header's project controls: the archived notice with Restore, and the owner's "Columns"
// and "Settings" sheets. Part of BoardView; talks to the stores so the sheets don't have to.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import AdminProblems from '@/components/AdminProblems.vue'
import ColumnsSheet from '@/components/ColumnsSheet.vue'
import ProjectSettingsSheet from '@/components/ProjectSettingsSheet.vue'
import { usePausedReason } from '@/composables/usePausedReason'
import { columnProblemKey, type ColumnArea } from '@/lib/columnForm'
import { useBoardStore } from '@/stores/board'
import { useProjectAdminStore, type AdminResult } from '@/stores/projectAdmin'
import type { ColumnCategory, ProjectUpdate } from '@/api/types'

const props = defineProps<{ projectId: string; pausedNoticeId: string }>()

const router = useRouter()
const board = useBoardStore()
const admin = useProjectAdminStore()
const { state, cardsByColumn } = storeToRefs(board)
const { project, columns, isSaving, problems: lateProblems } = storeToRefs(admin)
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
  openSheet.value = sheet
}

function close(isOpen: boolean): void {
  if (!isOpen) openSheet.value = null
}

/**
 * Runs one write for a control: no second one while it is on its way, and its failure is shown
 * there. If the control has gone by then, the store keeps it, named by `what`. True when saved and
 * this board is still the one shown.
 */
async function run(
  key: string,
  sheet: 'settings' | 'columns' | null,
  what: string,
  write: () => Promise<AdminResult<unknown>>,
  { isRepeatable = false } = {},
): Promise<boolean> {
  if (!isRepeatable && busy.value.has(key)) return false
  const started = session
  busy.value = new Set([...busy.value, key])
  problems.value = new Map([...problems.value].filter(([other]) => other !== key))
  const result = await write()
  const isHere = started === session
  if (isHere) busy.value = new Set([...busy.value].filter((other) => other !== key))
  if (result.status === 'failed') {
    if (isHere && openSheet.value === sheet) {
      problems.value = new Map([...problems.value, [key, result.message]])
    } else admin.report(`${what}: ${result.message}`)
  }
  return isHere && result.status === 'saved'
}

const projectName = (): string => `“${project.value?.name ?? 'Project'}”`
const columnName = (columnId: string): string =>
  `“${columns.value.find((column) => column.id === columnId)?.name ?? 'Column'}”`

function saveProject(changes: ProjectUpdate): void {
  const what = `Saving ${projectName()}`
  run('save', 'settings', what, () => admin.updateProject(id(), changes)).catch(() => undefined)
}

async function archive(): Promise<void> {
  const isSaved = await run('archive', 'settings', `Archiving ${projectName()}`, () =>
    admin.updateProject(id(), { archived: true }),
  )
  if (!isSaved) return
  openSheet.value = null
  await router.push('/projects')
}

function restore(): void {
  run('restore', null, `Restoring ${projectName()}`, () =>
    admin.updateProject(id(), { archived: false }),
  ).catch(() => undefined)
}

function changeColumn(
  columnId: string,
  area: ColumnArea,
  changes: { name: string } | { category: ColumnCategory },
): void {
  const what =
    'name' in changes
      ? `Renaming ${columnName(columnId)} to “${changes.name}”`
      : `Changing the category of ${columnName(columnId)}`
  run(columnProblemKey(columnId, area), 'columns', what, () =>
    admin.updateColumn(id(), columnId, changes),
  ).catch(() => undefined)
}

function moveColumn(columnId: string, afterId: string | null): void {
  run(
    columnProblemKey(columnId, 'order'),
    'columns',
    `Moving ${columnName(columnId)}`,
    () => admin.moveColumn(id(), columnId, afterId),
    // Each press is another move; they are sent in turn.
    { isRepeatable: true },
  ).catch(() => undefined)
}

async function addColumn(): Promise<void> {
  const name = newName.value.trim()
  const isSaved = await run(columnProblemKey('new', 'add'), 'columns', `Adding “${name}”`, () =>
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
  <AdminProblems :problems="lateProblems" @dismiss="admin.dismiss" />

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
      :is-saving="isSaving"
      :busy="busy"
      :problems="problems"
      @update:open="close"
      @rename="(id, name) => changeColumn(id, 'name', { name })"
      @move="moveColumn"
      @categorise="(id, category) => changeColumn(id, 'category', { category })"
      @add="addColumn"
    />
  </template>
</template>
