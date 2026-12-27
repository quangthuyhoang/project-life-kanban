// Project and column writes: create, restyle, archive and shape a board. Renames, colors and
// reorders show at once; everything else waits for the server. The server's answers go into the
// board and projects stores, so a refresh already on its way can't undo them. A write that gets no
// answer may still have landed, so what the server has is read before anything is said.
import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import {
  ApiError,
  apiErrorCode,
  createColumn as postColumn,
  createProject as postProject,
  describeWriteError,
  updateColumn as patchColumn,
  updateProject as patchProject,
} from '@/api/client'
import { positionBetween } from '@/lib/positions'
import { supabase } from '@/lib/supabase'
import { within } from '@/lib/timeout'
import { useAuthStore } from '@/stores/auth'
import {
  byPosition,
  READ_TIMEOUT_MS,
  useBoardStore,
  type BoardColumn,
  type BoardProject,
} from '@/stores/board'
import { useProjectsStore } from '@/stores/projects'
import { createWriteQueue, type Abandoned } from '@/stores/writeQueue'
import type {
  Column,
  ColumnCreate,
  ColumnUpdate,
  Project,
  ProjectCreate,
  ProjectUpdate,
} from '@/api/types'

export type AdminResult<T> =
  | { readonly status: 'saved'; readonly saved: T }
  | { readonly status: 'failed'; readonly message: string }
  | Abandoned

/** A failure with nowhere left to say it: its sheet or screen had gone. */
export interface AdminProblem {
  readonly key: number
  readonly message: string
}

/** A write on its way, with what it changes on screen meanwhile. */
type Shown = { readonly key: number; readonly id: string } & (
  | { readonly target: 'project'; readonly patch: Partial<BoardProject> }
  | { readonly target: 'column'; readonly patch: Partial<BoardColumn> }
  /** Column `id` goes right after column `afterId`, or first. */
  | { readonly target: 'move'; readonly afterId: string | null }
)
type Change = Shown extends infer S ? (S extends Shown ? Omit<S, 'key'> : never) : never

const ERRORS: Readonly<Record<string, string>> = {
  forbidden: 'Only an owner can do that.',
  not_found: 'This is gone, or you no longer have access to it.',
  project_archived: 'This project is archived. Restore it to make changes.',
  inbox_not_archivable: 'The Life Inbox can’t be archived.',
  needs_done_column: 'A project needs a Done column.',
  needs_open_column: 'A project needs a column that isn’t Done.',
}

// The API takes no id from us for these, so trying again could make a second one.
export const PROJECT_MAY_EXIST =
  'The server did not answer, so the project may have been created. ' +
  'Check your projects before trying again.'
export const COLUMN_MAY_EXIST =
  'The server did not answer, so the column may have been added. ' +
  'Check the columns before trying again.'

// What we had was out of date: read the board again.
const STALE_CODES: ReadonlySet<string> = new Set(Object.keys(ERRORS))

function describe(error: unknown): string {
  return ERRORS[apiErrorCode(error) ?? ''] ?? describeWriteError(error)
}

/** No answer: the write may or may not have landed, and only reading tells. */
function isUnanswered(error: unknown): boolean {
  return error instanceof ApiError && error.status === 0
}

/** The columns with `columnId` moved right after `afterId`, or first. */
function placed(
  columns: readonly BoardColumn[],
  columnId: string,
  afterId: string | null,
): readonly BoardColumn[] {
  const moved = columns.find((column) => column.id === columnId)
  if (!moved) return columns
  const others = columns.filter((column) => column.id !== columnId)
  const at = others.findIndex((column) => column.id === afterId) + 1
  return [...others.slice(0, at), moved, ...others.slice(at)]
}

export const useProjectAdminStore = defineStore('projectAdmin', () => {
  const auth = useAuthStore()
  const board = useBoardStore()
  const projects = useProjectsStore()
  // One write at a time per project, in the order they were made.
  const queue = createWriteQueue<Shown>(() => auth.user?.id)
  const problems = shallowRef<readonly AdminProblem[]>([])
  const lastKey = ref(0)

  /** The board's project with changes still on their way; null until a board is ready. */
  const project = computed<BoardProject | null>(() => {
    if (board.state.status !== 'ready') return null
    let shown: BoardProject = board.state.project
    for (const write of queue.pending.value) {
      if (write.target === 'project' && write.id === shown.id) shown = { ...shown, ...write.patch }
    }
    return shown
  })

  /** The board's columns in order, with changes still on their way. */
  const columns = computed<readonly BoardColumn[]>(() => {
    if (board.state.status !== 'ready') return []
    let shown: readonly BoardColumn[] = [...board.state.columns].sort(byPosition)
    for (const write of queue.pending.value) {
      if (write.target === 'column') {
        shown = shown.map((column) =>
          column.id === write.id ? { ...column, ...write.patch } : column,
        )
      } else if (write.target === 'move') {
        shown = placed(shown, write.id, write.afterId)
      }
    }
    return shown
  })

  /** Whether a save has taken longer than a moment. */
  const isSaving = computed(() => queue.slow.value.length > 0)

  /** Keeps a failure on screen until it is dismissed. */
  function report(message: string): void {
    lastKey.value += 1
    problems.value = [...problems.value, { key: lastKey.value, message }]
  }

  function dismiss(key: number): void {
    problems.value = problems.value.filter((problem) => problem.key !== key)
  }

  function takeProject(saved: Project): void {
    board.acceptProject(saved)
    projects.accept(saved)
  }

  /** The project as the server has it, taken into the stores; null if it can't be seen. */
  async function readProject(projectId: string): Promise<Project | null> {
    const { data, error } = await within(
      READ_TIMEOUT_MS,
      supabase.from('projects').select('*').eq('id', projectId).maybeSingle(),
    )
    if (error) throw error
    if (data) takeProject(data)
    return data
  }

  /** The project's columns as the server has them, taken into the board. */
  async function readColumns(projectId: string): Promise<readonly Column[]> {
    const { data, error } = await within(
      READ_TIMEOUT_MS,
      supabase.from('board_columns').select('*').eq('project_id', projectId),
    )
    if (error) throw error
    data.forEach(board.acceptColumn)
    return data
  }

  interface Write<T> {
    /** Writes with the same name are sent in turn. */
    readonly queue: string
    readonly shown: Change
    readonly send: () => Promise<T>
    /**
     * Reads the server after a write that got no answer: what was saved, when it turns out the
     * change landed, else null.
     */
    readonly confirm: () => Promise<T | null>
    /** What to say when there was no answer and `confirm` could not show that it landed. */
    readonly unanswered?: string
  }

  function write<T>({
    queue: name,
    shown,
    send,
    confirm,
    unanswered,
  }: Write<T>): Promise<AdminResult<T>> {
    lastKey.value += 1
    return queue.run<AdminResult<T>>(
      name,
      { ...shown, key: lastKey.value },
      async () => ({ status: 'saved', saved: await send() }),
      async (error) => {
        if (STALE_CODES.has(apiErrorCode(error) ?? '')) {
          board.refresh(name).catch(() => undefined)
          projects.load().catch(() => undefined)
        }
        if (!isUnanswered(error)) return { status: 'failed', message: describe(error) }
        const saved = await confirm().catch(() => null)
        if (saved !== null) return { status: 'saved', saved }
        return { status: 'failed', message: unanswered ?? describe(error) }
      },
    )
  }

  function createProject(body: ProjectCreate): Promise<AdminResult<Project>> {
    return write({
      queue: 'new',
      shown: { target: 'project', id: 'new', patch: {} },
      send: async () => {
        const saved = await postProject(body)
        takeProject(saved)
        return saved
      },
      // Nothing tells ours apart from one of the same name, so only show the list as it is.
      confirm: async () => {
        await within(READ_TIMEOUT_MS, projects.load())
        return null
      },
      unanswered: PROJECT_MAY_EXIST,
    })
  }

  /** Name, color and icon show at once; archiving and restoring wait for the server. */
  function updateProject(projectId: string, changes: ProjectUpdate): Promise<AdminResult<Project>> {
    const { name, color, icon, archived } = changes
    const patch: Partial<BoardProject> = {
      ...(name !== undefined && { name }),
      ...(color !== undefined && { color }),
      ...(icon !== undefined && { icon }),
    }
    return write({
      queue: projectId,
      shown: { target: 'project', id: projectId, patch },
      send: async () => {
        const saved = await patchProject(projectId, changes)
        takeProject(saved)
        return saved
      },
      confirm: async () => {
        const now = await readProject(projectId)
        const isLanded =
          now !== null &&
          (name === undefined || now.name === name) &&
          (color === undefined || now.color === color) &&
          (icon === undefined || now.icon === icon) &&
          (archived === undefined || (now.archived_at !== null) === archived)
        return isLanded ? now : null
      },
    })
  }

  function createColumn(projectId: string, body: ColumnCreate): Promise<AdminResult<Column>> {
    return write({
      queue: projectId,
      shown: { target: 'project', id: projectId, patch: {} },
      send: async () => {
        const saved = await postColumn(projectId, body)
        board.acceptColumn(saved)
        // Adding may have renumbered the others; the next move is worked out from them.
        await readColumns(projectId).catch(() => undefined)
        return saved
      },
      confirm: async () => {
        await readColumns(projectId)
        return null
      },
      unanswered: COLUMN_MAY_EXIST,
    })
  }

  /** Sends a column change and takes the answer. */
  async function patchAndTake(
    projectId: string,
    columnId: string,
    changes: ColumnUpdate,
  ): Promise<Column> {
    const saved = await patchColumn(columnId, changes)
    board.acceptColumn(saved)
    // Done changes complete or reopen cards.
    if (changes.category !== undefined) board.refresh(projectId).catch(() => undefined)
    // A new position may have renumbered the others; the next move is worked out from them.
    if (changes.position !== undefined) await readColumns(projectId).catch(() => undefined)
    return saved
  }

  async function findLanded(
    projectId: string,
    columnId: string,
    { name, category, position }: ColumnUpdate,
  ): Promise<Column | null> {
    const now = (await readColumns(projectId)).find((column) => column.id === columnId)
    const isLanded =
      now !== undefined &&
      (name === undefined || now.name === name) &&
      (category === undefined || now.category === category) &&
      (position === undefined || now.position === position)
    if (!isLanded) return null
    if (category !== undefined) board.refresh(projectId).catch(() => undefined)
    return now
  }

  /** A name shows at once; a category waits for the server. */
  function updateColumn(
    projectId: string,
    columnId: string,
    changes: Omit<ColumnUpdate, 'position'>,
  ): Promise<AdminResult<Column>> {
    const { name } = changes
    return write({
      queue: projectId,
      shown: { target: 'column', id: columnId, patch: { ...(name !== undefined && { name }) } },
      send: () => patchAndTake(projectId, columnId, changes),
      confirm: () => findLanded(projectId, columnId, changes),
    })
  }

  /**
   * Puts a column right after `afterId`, or first. The position is worked out when the move is
   * sent, from the columns the server then has, so queued moves end in the order the user saw.
   */
  function moveColumn(
    projectId: string,
    columnId: string,
    afterId: string | null,
  ): Promise<AdminResult<Column>> {
    let sent: ColumnUpdate = {}
    return write({
      queue: projectId,
      shown: { target: 'move', id: columnId, afterId },
      send: () => {
        const current = board.state.status === 'ready' ? board.state.columns : []
        const others = current.filter((column) => column.id !== columnId).sort(byPosition)
        const at = others.findIndex((column) => column.id === afterId) + 1
        sent = {
          position: positionBetween(others[at - 1]?.position ?? null, others[at]?.position ?? null),
        }
        return patchAndTake(projectId, columnId, sent)
      },
      confirm: () => findLanded(projectId, columnId, sent),
    })
  }

  return {
    project,
    columns,
    isSaving,
    problems,
    report,
    dismiss,
    createProject,
    updateProject,
    createColumn,
    updateColumn,
    moveColumn,
  }
})
