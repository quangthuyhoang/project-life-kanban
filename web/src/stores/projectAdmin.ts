// Project and column writes: create, restyle, archive and shape a board. Renames, colors and
// reorders show at once; everything else waits for the server. The server's answers go into the
// board and projects stores, so a refresh already on its way can't undo them. A write that gets no
// answer may still have landed: a create is sent once more under the same id, and what the server
// has is read before anything is said. Saying what failed is the caller's (stores/failures.ts).
import { computed } from 'vue'
import { defineStore } from 'pinia'
import {
  ApiError,
  apiErrorCode,
  createColumn as postColumn,
  createProject as postProject,
  describeWriteError,
  updateColumn as patchColumn,
  updateProject as patchProject,
  UserChangedError,
} from '@/api/client'
import { positionBetween } from '@/lib/positions'
import { supabase } from '@/lib/supabase'
import { within } from '@/lib/timeout'
import { newUuid } from '@/lib/uuid'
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

/** A write on its way, with what it changes on screen meanwhile. */
type Shown = { readonly key: number; readonly id: string } & (
  | { readonly target: 'project'; readonly patch: Partial<BoardProject> }
  | { readonly target: 'column'; readonly patch: Partial<BoardColumn> }
  /** Column `id` goes right after column `afterId`, or first. */
  | { readonly target: 'move'; readonly afterId: string | null }
  /** Shows nothing; `id` is the project getting a column, or NEW_PROJECT. */
  | { readonly target: 'create' }
)
type Change = Shown extends infer S ? (S extends Shown ? Omit<S, 'key'> : never) : never

const ERRORS: Readonly<Record<string, string>> = {
  forbidden: 'Only an owner can do that.',
  not_found: 'This is gone, or you no longer have access to it.',
  project_archived: 'This project is archived. Restore it to make changes.',
  inbox_not_archivable: 'The Life Inbox can’t be archived.',
  needs_done_column: 'A project needs a Done column.',
  needs_open_column: 'A project needs a column that isn’t Done.',
  id_unavailable: 'That could not be created. Try again.',
}

// The same request goes out under the same id again, so the server makes it at most once.
export const PROJECT_MAY_EXIST =
  'The server did not answer, so the project may have been created. ' +
  'Trying the same again will not make a second one.'
export const COLUMN_MAY_EXIST =
  'The server did not answer, so the column may have been added. ' +
  'Trying the same again will not make a second one.'

/** The queue, and the `id` shown, for a project that doesn't exist yet. */
const NEW_PROJECT = 'new'

// What we had was out of date: read the board again.
const STALE_CODES: ReadonlySet<string> = new Set(Object.keys(ERRORS))

function describe(error: unknown): string {
  return ERRORS[apiErrorCode(error) ?? ''] ?? describeWriteError(error)
}

/** No answer: the write may or may not have landed, and only reading tells. */
function isUnanswered(error: unknown): boolean {
  return error instanceof ApiError && error.status === 0
}

/** Sends again, once, when there is no answer. Only for requests the server acts on at most once. */
async function sendTwice<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send()
  } catch (error) {
    if (!isUnanswered(error)) throw error
    try {
      return await send()
    } catch (again) {
      if (again instanceof UserChangedError) throw again
      // Whatever the second says, the first may have landed.
      throw error
    }
  }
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
  let lastKey = 0
  // The id each create not yet seen to succeed was sent under, by what it asked for.
  const createIds = new Map<string, string>()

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

  const isWriting = computed(() => queue.pending.value.length > 0)

  function isCreating(id: string): boolean {
    return queue.pending.value.some((write) => write.target === 'create' && write.id === id)
  }

  /** Whether a column is being added to this project. */
  function isAddingColumn(projectId: string): boolean {
    return isCreating(projectId)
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
    lastKey += 1
    return queue.run<AdminResult<T>>(
      name,
      { ...shown, key: lastKey },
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

  /** The id for a create of `what`: the same one until it is seen to have succeeded. */
  function createId(what: string): string {
    const id = createIds.get(what) ?? newUuid()
    createIds.set(what, id)
    return id
  }

  /** Sends a create, and forgets its id once that is used up or can't be used. */
  async function createUnder<T>(what: string, send: () => Promise<T>): Promise<T> {
    try {
      const saved = await sendTwice(send)
      createIds.delete(what)
      return saved
    } catch (error) {
      if (apiErrorCode(error) === 'id_unavailable') createIds.delete(what)
      throw error
    }
  }

  function createProject(body: ProjectCreate): Promise<AdminResult<Project>> {
    const { name, template, color, icon } = body
    const what = JSON.stringify([name, template, color, icon])
    const id = createId(what)
    return write({
      queue: NEW_PROJECT,
      shown: { target: 'create', id: NEW_PROJECT },
      send: async () => {
        const saved = await createUnder(what, () => postProject({ ...body, id }))
        takeProject(saved)
        return saved
      },
      confirm: async () => {
        const saved = await readProject(id)
        if (saved) createIds.delete(what)
        // Not there yet: show the list as it is.
        else await within(READ_TIMEOUT_MS, projects.load())
        return saved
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
    const { name, category, position } = body
    const what = JSON.stringify([projectId, name, category, position])
    const id = createId(what)
    return write({
      queue: projectId,
      shown: { target: 'create', id: projectId },
      send: async () => {
        const saved = await createUnder(what, () => postColumn(projectId, { ...body, id }))
        board.acceptColumn(saved)
        // Adding may have renumbered the others; the next move is worked out from them.
        await readColumns(projectId).catch(() => undefined)
        return saved
      },
      confirm: async () => {
        const saved = (await readColumns(projectId)).find((column) => column.id === id)
        if (saved) createIds.delete(what)
        return saved ?? null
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
    isWriting,
    isCreatingProject: computed(() => isCreating(NEW_PROJECT)),
    isAddingColumn,
    createProject,
    updateProject,
    createColumn,
    updateColumn,
    moveColumn,
  }
})
