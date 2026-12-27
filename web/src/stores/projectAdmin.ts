// Project and column writes: create, restyle, archive and shape a board. Renames, colours and
// reorders show at once; everything else waits for the server. The server's answers go into the
// board and projects stores, so a refresh already on its way can't undo them.
import { computed, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import {
  apiErrorCode,
  createColumn as postColumn,
  createProject as postProject,
  describeWriteError,
  updateColumn as patchColumn,
  updateProject as patchProject,
  UserChangedError,
} from '@/api/client'
import { byPosition, useBoardStore, type BoardColumn, type BoardProject } from '@/stores/board'
import { useAuthStore } from '@/stores/auth'
import { useProjectsStore } from '@/stores/projects'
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
  /** The user signed out or switched; say and undo nothing. */
  | { readonly status: 'abandoned' }

/** A change that is shown but not yet answered. */
type Shown =
  | { readonly target: 'project'; readonly id: string; readonly patch: Partial<BoardProject> }
  | { readonly target: 'column'; readonly id: string; readonly patch: Partial<BoardColumn> }

const ERRORS: Readonly<Record<string, string>> = {
  forbidden: 'Only an owner can do that.',
  not_found: 'This is gone, or you no longer have access to it.',
  project_archived: 'This project is archived. Restore it to make changes.',
  inbox_not_archivable: 'The Life Inbox can’t be archived.',
  needs_done_column: 'A project needs a Done column.',
  needs_open_column: 'A project needs a column that isn’t Done.',
}

// What we had was out of date: read the board again.
const STALE_CODES: ReadonlySet<string> = new Set(Object.keys(ERRORS))

function describe(error: unknown): string {
  return ERRORS[apiErrorCode(error) ?? ''] ?? describeWriteError(error)
}

export const useProjectAdminStore = defineStore('projectAdmin', () => {
  const auth = useAuthStore()
  const board = useBoardStore()
  const projects = useProjectsStore()
  const pending = shallowRef<readonly (Shown & { readonly key: number })[]>([])
  let lastKey = 0
  // One write at a time per project, in the order they were made.
  const queues = new Map<string, Promise<unknown>>()

  /** The board's project with changes still on their way; null until a board is ready. */
  const project = computed<BoardProject | null>(() => {
    if (board.state.status !== 'ready') return null
    let shown: BoardProject = board.state.project
    for (const write of pending.value) {
      if (write.target === 'project' && write.id === shown.id) shown = { ...shown, ...write.patch }
    }
    return shown
  })

  /** The board's columns in order, with changes still on their way. */
  const columns = computed<readonly BoardColumn[]>(() => {
    if (board.state.status !== 'ready') return []
    return board.state.columns
      .map((column) => {
        let shown: BoardColumn = column
        for (const write of pending.value) {
          if (write.target === 'column' && write.id === shown.id) {
            shown = { ...shown, ...write.patch }
          }
        }
        return shown
      })
      .sort(byPosition)
  })

  function takeProject(saved: Project): void {
    board.acceptProject(saved)
    projects.accept(saved)
  }

  function takeColumn(saved: Column): void {
    board.acceptColumn(saved)
  }

  function write<T>(
    projectId: string,
    shown: Shown | null,
    send: () => Promise<T>,
    take: (saved: T) => void,
  ): Promise<AdminResult<T>> {
    const userId = auth.user?.id
    const key = ++lastKey
    if (shown) pending.value = [...pending.value, { ...shown, key }]
    const drop = (): void => {
      pending.value = pending.value.filter((other) => other.key !== key)
    }
    const run = async (): Promise<AdminResult<T>> => {
      // Queued behind another write, the user may have changed: don't send it as somebody else.
      if (auth.user?.id !== userId) return { status: 'abandoned' }
      try {
        const saved = await send()
        take(saved)
        drop()
        return { status: 'saved', saved }
      } catch (error) {
        if (error instanceof UserChangedError) return { status: 'abandoned' }
        drop()
        if (STALE_CODES.has(apiErrorCode(error) ?? '')) {
          board.refresh(projectId).catch(() => undefined)
          projects.load().catch(() => undefined)
        }
        return { status: 'failed', message: describe(error) }
      }
    }
    const result = (queues.get(projectId) ?? Promise.resolve()).then(run)
    queues.set(
      projectId,
      result.catch(() => undefined),
    )
    return result
  }

  function createProject(body: ProjectCreate): Promise<AdminResult<Project>> {
    return write('new', null, () => postProject(body), takeProject)
  }

  /** Name, colour and icon show at once; archiving and restoring wait for the server. */
  function updateProject(projectId: string, changes: ProjectUpdate): Promise<AdminResult<Project>> {
    const { name, color, icon } = changes
    const patch: Partial<BoardProject> = {
      ...(name !== undefined && { name }),
      ...(color !== undefined && { color }),
      ...(icon !== undefined && { icon }),
    }
    const shown: Shown = { target: 'project', id: projectId, patch }
    return write(projectId, shown, () => patchProject(projectId, changes), takeProject)
  }

  function createColumn(projectId: string, body: ColumnCreate): Promise<AdminResult<Column>> {
    return write(
      projectId,
      null,
      () => postColumn(projectId, body),
      (saved) => {
        takeColumn(saved)
        // Adding may have renumbered the others.
        board.refresh(projectId).catch(() => undefined)
      },
    )
  }

  /** Name and position show at once; a category waits for the server. */
  function updateColumn(
    projectId: string,
    columnId: string,
    changes: ColumnUpdate,
  ): Promise<AdminResult<Column>> {
    const { name, position, category } = changes
    const patch: Partial<BoardColumn> = {
      ...(name !== undefined && { name }),
      ...(position !== undefined && { position }),
    }
    const shown: Shown = { target: 'column', id: columnId, patch }
    return write(
      projectId,
      shown,
      () => patchColumn(columnId, changes),
      (saved) => {
        takeColumn(saved)
        // Done changes complete or reopen cards, and a new position may renumber the columns.
        if (category !== undefined || position !== undefined) {
          board.refresh(projectId).catch(() => undefined)
        }
      },
    )
  }

  return { project, columns, createProject, updateProject, createColumn, updateColumn }
})
