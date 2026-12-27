<script setup lang="ts">
// The board header's project controls: the archived notice with Restore, and the owner's "Columns"
// and "Settings" sheets. Part of BoardView; talks to the stores so the sheets don't have to.
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import ColumnsSheet from '@/components/ColumnsSheet.vue'
import ProjectSettingsSheet from '@/components/ProjectSettingsSheet.vue'
import { usePausedReason } from '@/composables/usePausedReason'
import { columnProblemKey, type ColumnArea } from '@/lib/columnForm'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import { useFailuresStore, type FailedWrite, type NewFailure } from '@/stores/failures'
import { useProjectAdminStore, type AdminResult } from '@/stores/projectAdmin'
import type { ColumnCategory, ProjectUpdate } from '@/api/types'

const props = defineProps<{ projectId: string; pausedNoticeId: string }>()

const router = useRouter()
const auth = useAuthStore()
const board = useBoardStore()
const admin = useProjectAdminStore()
const failures = useFailuresStore()
const { state, cardsByColumn } = storeToRefs(board)
const { project, columns, isSaving } = storeToRefs(admin)
const pausedReason = usePausedReason()

const isOwner = computed(() => state.value.status === 'ready' && state.value.role === 'owner')
const isArchived = computed(() => project.value !== null && project.value.archived_at !== null)
const isBlocked = computed(() => pausedReason.value !== null || isArchived.value)
const blockedNoticeId = computed(() => (isBlocked.value ? props.pausedNoticeId : undefined))
const cardCounts = computed(
  () => new Map([...cardsByColumn.value].map(([id, cards]) => [id, cards.length])),
)

const openSheet = ref<'settings' | 'columns' | null>(null)
const running = ref<ReadonlySet<string>>(new Set())
// A column being added is busy until the store has its answer, however often this board is left.
const busy = computed<ReadonlySet<string>>(() =>
  admin.isAddingColumn(id())
    ? new Set([...running.value, columnProblemKey('new', 'add')])
    : running.value,
)
/** Failures shown next to their controls, and what the app keeps if the controls go. */
const inSheet = ref<ReadonlyMap<string, { message: string; failure: NewFailure }>>(new Map())
const problems = computed<ReadonlyMap<string, string>>(
  () => new Map([...inSheet.value].map(([key, { message }]) => [key, message])),
)
/** The project's name when the sheet was opened; it may not be readable when the sheet closes. */
let openedName = ''
const newName = ref('')
const newCategory = ref<ColumnCategory>('todo')
// Which board a late answer belongs to.
let session = 0

watch(
  () => props.projectId,
  () => {
    session += 1
    openSheet.value = null
    running.value = new Set()
    inSheet.value = new Map()
    newName.value = ''
  },
)
// Leaving the board: a late answer must not navigate or speak.
onBeforeUnmount(() => (session += 1))
watch([isOwner, isArchived], ([owner, archived]) => {
  if (owner && !archived) return
  // Reloading, or archiving it from here, is expected; anything else is said.
  const isExpected = state.value.status === 'loading' || running.value.has('archive')
  if (openSheet.value !== null && !isExpected) sayWhyClosed(archived)
  openSheet.value = null
})

/** The loaded project's id; the route's may differ in case. */
function id(): string {
  return project.value?.id ?? props.projectId
}

function sayWhyClosed(archived: boolean): void {
  const reason = archived ? 'the project was archived' : 'you are no longer an owner'
  const message =
    `The settings of “${openedName}” were closed because ${reason}. ` +
    'Anything you had typed there was not saved.'
  failures.report({ kind: 'project', projectId: id(), message })
  for (const { failure } of inSheet.value.values()) failures.report(failure)
  inSheet.value = new Map()
}

function open(sheet: 'settings' | 'columns'): void {
  inSheet.value = new Map()
  openedName = project.value?.name ?? 'Project'
  openSheet.value = sheet
}

function close(isOpen: boolean): void {
  if (!isOpen) openSheet.value = null
}

const settingsSheet = useTemplateRef<InstanceType<typeof ProjectSettingsSheet>>('settingsSheet')
const columnsSheet = useTemplateRef<InstanceType<typeof ColumnsSheet>>('columnsSheet')

// These sheets have no entry in the history, so Back closes one and stays on the board.
function mayNavigate(): boolean {
  if (openSheet.value === null || !auth.isSignedIn) return true
  const shown = openSheet.value === 'settings' ? settingsSheet.value : columnsSheet.value
  if (shown?.requestClose() ?? true) openSheet.value = null
  return false
}
onBeforeRouteUpdate(mayNavigate)
onBeforeRouteLeave(mayNavigate)

/**
 * Runs one write for a control: no second one while it is on its way, and its failure is shown
 * there. If the control has gone by then, `toFailure` says what the app is to keep instead. True
 * when saved and this board is still the one shown.
 */
async function run(
  key: string,
  sheet: 'settings' | 'columns' | null,
  toFailure: (reason: string) => NewFailure,
  write: () => Promise<AdminResult<unknown>>,
  { isRepeatable = false } = {},
): Promise<boolean> {
  if (!isRepeatable && busy.value.has(key)) return false
  const started = session
  running.value = new Set([...running.value, key])
  inSheet.value = new Map([...inSheet.value].filter(([other]) => other !== key))
  const result = await write()
  const isHere = started === session
  if (isHere) running.value = new Set([...running.value].filter((other) => other !== key))
  if (result.status === 'failed') {
    const failure = toFailure(result.message)
    if (isHere && openSheet.value === sheet) {
      inSheet.value = new Map([...inSheet.value, [key, { message: result.message, failure }]])
    } else failures.report(failure)
  }
  return isHere && result.status === 'saved'
}

/** A failed change to this project, saying what it was. */
function failed(what: string, write?: FailedWrite): (reason: string) => NewFailure {
  const failure = write ?? { kind: 'project' as const, projectId: id() }
  return (reason) => ({ ...failure, message: `${what}: ${reason}` })
}

const projectName = (): string => `“${project.value?.name ?? 'Project'}”`
const columnName = (columnId: string): string =>
  `“${columns.value.find((column) => column.id === columnId)?.name ?? 'Column'}”`

function saveProject(changes: ProjectUpdate): void {
  const what =
    changes.name === undefined
      ? `Saving ${projectName()}`
      : `Renaming ${projectName()} to “${changes.name}”`
  run('save', 'settings', failed(what), () => admin.updateProject(id(), changes)).catch(
    () => undefined,
  )
}

async function archive(): Promise<void> {
  const what = failed(`Archiving ${projectName()}`)
  const isSaved = await run('archive', 'settings', what, () =>
    admin.updateProject(id(), { archived: true }),
  )
  if (!isSaved) return
  openSheet.value = null
  await router.push('/projects')
}

function restore(): void {
  const what = failed(`Restoring ${projectName()}`)
  run('restore', null, what, () => admin.updateProject(id(), { archived: false })).catch(
    () => undefined,
  )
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
  run(columnProblemKey(columnId, area), 'columns', failed(what), () =>
    admin.updateColumn(id(), columnId, changes),
  ).catch(() => undefined)
}

function moveColumn(columnId: string, afterId: string | null): void {
  run(
    columnProblemKey(columnId, 'order'),
    'columns',
    failed(`Moving ${columnName(columnId)}`),
    () => admin.moveColumn(id(), columnId, afterId),
    // Each press is another move; they are sent in turn.
    { isRepeatable: true },
  ).catch(() => undefined)
}

async function addColumn(): Promise<void> {
  const name = newName.value.trim()
  const projectId = id()
  const body = { name, category: newCategory.value }
  const write: FailedWrite = { kind: 'new-column', projectId, body }
  const what = failed(`Adding “${name}”`, write)
  const isSaved = await run(columnProblemKey('new', 'add'), 'columns', what, () =>
    admin.createColumn(projectId, body),
  )
  if (!isSaved) return
  failures.resolve(write)
  if (newName.value.trim() === name) newName.value = ''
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

  <!-- Mounted only while open, so each opening starts from what is there now. -->
  <template v-if="isOwner && project">
    <ProjectSettingsSheet
      v-if="openSheet === 'settings'"
      ref="settingsSheet"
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
      ref="columnsSheet"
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
