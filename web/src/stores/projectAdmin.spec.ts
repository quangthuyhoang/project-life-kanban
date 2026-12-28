// Tests for the project and column writes: what shows at once, what rolls back, and that a refresh
// already on its way never undoes a saved change.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
vi.mock('@/lib/supabase', () => ({ supabase: db }))
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  createProject: vi.fn(),
  updateProject: vi.fn(),
  createColumn: vi.fn(),
  updateColumn: vi.fn(),
}))

import {
  ApiError,
  createColumn,
  createProject,
  updateColumn,
  updateProject,
  UserChangedError,
} from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { READ_TIMEOUT_MS } from '@/lib/timeout'
import { useBoardStore } from '@/stores/board'
import { COLUMN_MAY_EXIST, PROJECT_MAY_EXIST, useProjectAdminStore } from '@/stores/projectAdmin'
import { useProjectsStore } from '@/stores/projects'
import { SLOW_SAVE_MS } from '@/stores/writeQueue'
import { makeColumn, makeProject, PROJECT_ID } from '@/stores/board.fixtures'
import { makeColumnOut, makeProjectOut } from '@/stores/projectAdmin.fixtures'
import type { FakeRequest, FakeResponse } from '@/stores/board.fixtures'

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (reason: unknown) => void = () => undefined
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

/** Holds back the next read of a table, answering it with what it held when it was asked. */
function holdRead(table: string): () => Promise<void> {
  let release: (() => void) | null = null
  db.intercept = (request: FakeRequest) => {
    if (request.table !== table || release) return null
    const answer = structuredClone(db.answer(request))
    return new Promise<FakeResponse>((resolve) => (release = () => resolve(answer)))
  }
  return async () => {
    await vi.waitFor(() => expect(release).not.toBeNull())
    release?.()
  }
}

const offline = new ApiError(0, 'Network error')
const names = (): string[] => useProjectAdminStore().columns.map((column) => column.name)

beforeEach(async () => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  db.reset()
  db.tables.projects = [{ ...makeProject(), project_members: [] }]
  db.tables.board_columns = [
    makeColumn({ position: 1000 }),
    makeColumn({ id: 'doing', name: 'Doing', category: 'in_progress', position: 2000 }),
    makeColumn({ id: 'done', name: 'Done', category: 'done', position: 3000 }),
  ]
  Object.assign(useAuthStore(), { session: { user: { id: 'u1' } } })
  await useBoardStore().load(PROJECT_ID)
})

describe('updating a project', () => {
  it('shows the name and color at once and keeps the saved ones', async () => {
    const answer = deferred<ReturnType<typeof makeProjectOut>>()
    vi.mocked(updateProject).mockReturnValue(answer.promise)
    const admin = useProjectAdminStore()
    const done = admin.updateProject(PROJECT_ID, { name: 'Home', color: '#dc2626' })
    expect(admin.project).toMatchObject({ name: 'Home', color: '#dc2626' })
    answer.resolve(makeProjectOut({ name: 'Home', color: '#dc2626' }))
    await expect(done).resolves.toMatchObject({ status: 'saved' })
    expect(admin.project).toMatchObject({ name: 'Home', color: '#dc2626' })
  })

  it('rolls back only the change that failed, keeping one still on its way', async () => {
    const first = deferred<ReturnType<typeof makeProjectOut>>()
    const second = deferred<ReturnType<typeof makeProjectOut>>()
    vi.mocked(updateProject).mockReturnValueOnce(first.promise)
    vi.mocked(updateProject).mockReturnValueOnce(second.promise)
    const admin = useProjectAdminStore()
    const rename = admin.updateProject(PROJECT_ID, { name: 'Home' })
    const recolor = admin.updateProject(PROJECT_ID, { color: '#dc2626' })
    first.reject(offline)
    await expect(rename).resolves.toMatchObject({ status: 'failed' })
    expect(admin.project).toMatchObject({ name: 'House', color: '#dc2626' })
    second.resolve(makeProjectOut({ color: '#dc2626' }))
    await recolor
    expect(admin.project).toMatchObject({ name: 'House', color: '#dc2626' })
  })

  it('sends the writes of one project one at a time', async () => {
    const first = deferred<ReturnType<typeof makeProjectOut>>()
    vi.mocked(updateProject).mockReturnValue(first.promise)
    const admin = useProjectAdminStore()
    admin.updateProject(PROJECT_ID, { name: 'A' }).catch(() => undefined)
    admin.updateProject(PROJECT_ID, { name: 'B' }).catch(() => undefined)
    await Promise.resolve()
    expect(updateProject).toHaveBeenCalledTimes(1)
  })

  it('does not show archiving before the server says so', async () => {
    const answer = deferred<ReturnType<typeof makeProjectOut>>()
    vi.mocked(updateProject).mockReturnValue(answer.promise)
    const admin = useProjectAdminStore()
    const done = admin.updateProject(PROJECT_ID, { archived: true })
    expect(admin.project?.archived_at).toBeNull()
    answer.resolve(makeProjectOut({ archived_at: '2026-12-27T00:00:00Z' }))
    await done
    expect(admin.project?.archived_at).toBe('2026-12-27T00:00:00Z')
  })

  it('is not undone by a board refresh that was already on its way', async () => {
    vi.mocked(updateProject).mockResolvedValue(makeProjectOut({ name: 'Home' }))
    const release = holdRead('projects')
    const refresh = useBoardStore().load(PROJECT_ID)
    await useProjectAdminStore().updateProject(PROJECT_ID, { name: 'Home' })
    release()
    await refresh
    expect(useProjectAdminStore().project?.name).toBe('Home')
  })

  it('takes what a later refresh says', async () => {
    vi.mocked(updateProject).mockResolvedValue(makeProjectOut({ name: 'Home' }))
    await useProjectAdminStore().updateProject(PROJECT_ID, { name: 'Home' })
    db.tables.projects = [{ ...makeProject({ name: 'Theirs' }) }]
    await useBoardStore().load(PROJECT_ID)
    expect(useProjectAdminStore().project?.name).toBe('Theirs')
  })

  it('moves a restored project back in the list, and a stale list load cannot undo it', async () => {
    db.tables.projects = [
      { ...makeProject({ archived_at: '2026-12-01T00:00:00Z' }), project_members: [] },
    ]
    const projects = useProjectsStore()
    await projects.load()
    const release = holdRead('projects')
    const stale = projects.load()
    await vi.waitFor(() => expect(db.requests.length).toBeGreaterThan(0))
    db.tables.projects = [{ ...makeProject(), project_members: [] }]
    vi.mocked(updateProject).mockResolvedValue(makeProjectOut())
    await useProjectAdminStore().updateProject(PROJECT_ID, { archived: false })
    release()
    await stale
    expect(projects.state).toMatchObject({ data: [{ id: PROJECT_ID }], archived: [] })
  })

  it('says nothing and keeps the store when the user changed', async () => {
    vi.mocked(updateProject).mockRejectedValue(new UserChangedError())
    const result = await useProjectAdminStore().updateProject(PROJECT_ID, { name: 'Home' })
    expect(result).toEqual({ status: 'abandoned' })
  })

  it('does not send a queued write as the next user', async () => {
    const first = deferred<ReturnType<typeof makeProjectOut>>()
    vi.mocked(updateProject).mockReturnValue(first.promise)
    const admin = useProjectAdminStore()
    const one = admin.updateProject(PROJECT_ID, { name: 'A' })
    const two = admin.updateProject(PROJECT_ID, { name: 'B' })
    await Promise.resolve()
    Object.assign(useAuthStore(), { session: { user: { id: 'u2' } } })
    first.resolve(makeProjectOut({ name: 'A' }))
    await one
    await expect(two).resolves.toEqual({ status: 'abandoned' })
    expect(updateProject).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['forbidden', 'Only an owner can do that.'],
    ['inbox_not_archivable', 'The Life Inbox can’t be archived.'],
    ['project_archived', 'This project is archived. Restore it to make changes.'],
  ])('explains %s and reads the board again', async (code, message) => {
    vi.mocked(updateProject).mockRejectedValue(new ApiError(409, 'no', { code }))
    db.requests.length = 0
    const result = await useProjectAdminStore().updateProject(PROJECT_ID, { name: 'Home' })
    expect(result).toEqual({ status: 'failed', message })
    await vi.waitFor(() =>
      expect(db.requests.some((request) => request.table === 'board_columns')).toBe(true),
    )
  })
})

describe('updating columns', () => {
  it('moves a column at once and rolls it back on failure', async () => {
    const answer = deferred<ReturnType<typeof makeColumnOut>>()
    vi.mocked(updateColumn).mockReturnValue(answer.promise)
    const done = useProjectAdminStore().moveColumn(PROJECT_ID, 'doing', null)
    expect(names()).toEqual(['Doing', 'To do', 'Done'])
    answer.reject(offline)
    await done
    expect(names()).toEqual(['To do', 'Doing', 'Done'])
  })

  it('renames at once and rolls back on failure', async () => {
    const answer = deferred<ReturnType<typeof makeColumnOut>>()
    vi.mocked(updateColumn).mockReturnValue(answer.promise)
    const done = useProjectAdminStore().updateColumn(PROJECT_ID, 'doing', { name: 'Now' })
    expect(names()).toContain('Now')
    answer.reject(offline)
    await done
    expect(names()).not.toContain('Now')
  })

  it('is not undone by a refresh that was already on its way', async () => {
    vi.mocked(updateColumn).mockResolvedValue(makeColumnOut({ id: 'doing', name: 'Now' }))
    const release = holdRead('board_columns')
    const refresh = useBoardStore().load(PROJECT_ID)
    await useProjectAdminStore().updateColumn(PROJECT_ID, 'doing', { name: 'Now' })
    release()
    await refresh
    expect(names()).toContain('Now')
  })

  it('waits for the server to change a category, then reads the cards again', async () => {
    const answer = deferred<ReturnType<typeof makeColumnOut>>()
    vi.mocked(updateColumn).mockReturnValue(answer.promise)
    const admin = useProjectAdminStore()
    const done = admin.updateColumn(PROJECT_ID, 'doing', { category: 'done' })
    expect(admin.columns.find((column) => column.id === 'doing')?.category).toBe('in_progress')
    db.requests.length = 0
    db.tables.board_columns = (db.tables.board_columns ?? []).map((column) =>
      column.id === 'doing' ? { ...column, category: 'done' } : column,
    )
    answer.resolve(makeColumnOut({ id: 'doing', name: 'Doing', category: 'done' }))
    await done
    expect(admin.columns.find((column) => column.id === 'doing')?.category).toBe('done')
    await vi.waitFor(() => expect(db.requests.some((r) => r.table === 'cards')).toBe(true))
  })

  it('shows a new column without waiting for the reload', async () => {
    vi.mocked(createColumn).mockResolvedValue(
      makeColumnOut({ id: 'new', name: 'Later', position: 4000 }),
    )
    db.intercept = () => new Promise(() => undefined)
    useProjectAdminStore()
      .createColumn(PROJECT_ID, { name: 'Later', category: 'backlog' })
      .catch(() => undefined)
    await vi.waitFor(() => expect(names()).toEqual(['To do', 'Doing', 'Done', 'Later']))
  })

  it.each([
    ['needs_done_column', 'A project needs a Done column.'],
    ['needs_open_column', 'A project needs a column that isn’t Done.'],
  ])('explains %s', async (code, message) => {
    vi.mocked(updateColumn).mockRejectedValue(new ApiError(409, 'no', { code }))
    const result = await useProjectAdminStore().updateColumn(PROJECT_ID, 'done', {
      category: 'todo',
    })
    expect(result).toEqual({ status: 'failed', message })
  })
})

describe('a write that gets no answer', () => {
  const rename = (name: string) => useProjectAdminStore().updateProject(PROJECT_ID, { name })
  const serverHas = (project: Parameters<typeof makeProjectOut>[0]): void => {
    db.tables.projects = [{ ...makeProjectOut(project) }]
  }
  const serverColumn = (id: string, changes: object): void => {
    db.tables.board_columns = (db.tables.board_columns ?? []).map((column) =>
      column.id === id ? { ...column, ...changes } : column,
    )
  }
  const failed = 'Could not reach the server, so this may not have been saved.'

  it('counts as saved when the server turns out to have the change', async () => {
    vi.mocked(updateProject).mockImplementation(() => {
      serverHas({ name: 'Home' })
      return Promise.reject(offline)
    })
    await expect(rename('Home')).resolves.toMatchObject({ status: 'saved' })
    expect(useProjectAdminStore().project?.name).toBe('Home')
  })

  it('counts as failed when the server has the old value', async () => {
    serverHas({})
    vi.mocked(updateProject).mockRejectedValue(offline)
    await expect(rename('Home')).resolves.toEqual({ status: 'failed', message: failed })
    expect(useProjectAdminStore().project?.name).toBe('House')
  })

  it('keeps showing the change until the server has been read', async () => {
    vi.mocked(updateProject).mockRejectedValue(offline)
    serverHas({ name: 'Home' })
    const release = holdRead('projects')
    const done = rename('Home')
    await vi.waitFor(() => expect(updateProject).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve))
    expect(useProjectAdminStore().project?.name).toBe('Home')
    await release()
    await done
    expect(useProjectAdminStore().project?.name).toBe('Home')
  })

  it('counts as failed when the server cannot be read either', async () => {
    vi.mocked(updateProject).mockRejectedValue(offline)
    db.intercept = () => Promise.resolve({ data: null, error: new Error('down'), count: null })
    await expect(rename('Home')).resolves.toEqual({ status: 'failed', message: failed })
    expect(useProjectAdminStore().project?.name).toBe('House')
  })

  it('gives up reading after a while', async () => {
    vi.useFakeTimers()
    vi.mocked(updateProject).mockRejectedValue(offline)
    db.intercept = () => new Promise(() => undefined)
    const done = rename('Home')
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS)
    await expect(done).resolves.toEqual({ status: 'failed', message: failed })
    vi.useRealTimers()
  })

  it.each([
    ['name', { name: 'Home' }, { name: 'Home' }],
    ['color', { color: '#dc2626' }, { color: '#dc2626' }],
    ['icon', { icon: '🏠' }, { icon: '🏠' }],
    ['archive', { archived: true }, { archived_at: '2026-12-27T00:00:00Z' }],
  ])('checks the %s before calling it saved', async (_, changes, after) => {
    serverHas({})
    vi.mocked(updateProject).mockRejectedValue(offline)
    const admin = useProjectAdminStore()
    await expect(admin.updateProject(PROJECT_ID, changes)).resolves.toMatchObject({
      status: 'failed',
    })
    serverHas(after)
    await expect(admin.updateProject(PROJECT_ID, changes)).resolves.toMatchObject({
      status: 'saved',
    })
  })

  it.each([
    ['name', { name: 'Now' }],
    ['category', { category: 'blocked' as const }],
  ])('checks a column %s before calling it saved', async (_, changes) => {
    vi.mocked(updateColumn).mockRejectedValue(offline)
    const admin = useProjectAdminStore()
    await expect(admin.updateColumn(PROJECT_ID, 'doing', changes)).resolves.toMatchObject({
      status: 'failed',
    })
    serverColumn('doing', changes)
    await expect(admin.updateColumn(PROJECT_ID, 'doing', changes)).resolves.toMatchObject({
      status: 'saved',
    })
  })

  it('reads the cards again when a category change turns out to have landed', async () => {
    vi.mocked(updateColumn).mockImplementation(() => {
      serverColumn('doing', { category: 'done' })
      db.requests.length = 0
      return Promise.reject(offline)
    })
    await useProjectAdminStore().updateColumn(PROJECT_ID, 'doing', { category: 'done' })
    await vi.waitFor(() => expect(db.requests.some((r) => r.table === 'cards')).toBe(true))
  })

  it('checks a column move before calling it saved', async () => {
    vi.mocked(updateColumn).mockRejectedValueOnce(offline)
    const admin = useProjectAdminStore()
    await expect(admin.moveColumn(PROJECT_ID, 'doing', null)).resolves.toMatchObject({
      status: 'failed',
    })
    expect(names()).toEqual(['To do', 'Doing', 'Done'])
    vi.mocked(updateColumn).mockImplementationOnce(() => {
      serverColumn('doing', { position: 0 })
      return Promise.reject(offline)
    })
    await expect(admin.moveColumn(PROJECT_ID, 'doing', null)).resolves.toMatchObject({
      status: 'saved',
    })
    expect(names()).toEqual(['Doing', 'To do', 'Done'])
  })

  const sentIds = (send: typeof createProject | typeof createColumn) =>
    vi.mocked(send).mock.calls.map((call) => Reflect.get(Object(call.at(-1)), 'id'))
  const shed = { name: 'Shed', template: 'family' } as const
  const later = { name: 'Later', category: 'backlog' } as const

  /** The server's row for the id that was sent, as if the create had landed. */
  function landProject(): void {
    const id = String(sentIds(createProject)[0])
    db.tables.projects = [
      ...(db.tables.projects ?? []),
      { ...makeProject({ id, name: 'Shed' }), project_members: [] },
    ]
  }

  it('sends a create again, once, under the same id', async () => {
    vi.mocked(createProject)
      .mockRejectedValueOnce(offline)
      .mockResolvedValueOnce(makeProjectOut({ id: 'new', name: 'Shed' }))
    const result = await useProjectAdminStore().createProject(shed)
    expect(result).toMatchObject({ status: 'saved' })
    const ids = sentIds(createProject)
    expect(ids).toHaveLength(2)
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(ids[1]).toBe(ids[0])
  })

  it('does not send a refused create again', async () => {
    vi.mocked(createProject).mockRejectedValue(new ApiError(403, 'no', { code: 'forbidden' }))
    await useProjectAdminStore().createProject(shed)
    expect(createProject).toHaveBeenCalledTimes(1)
  })

  it('counts a project found under its id as saved', async () => {
    vi.mocked(createProject).mockImplementation(() => {
      if (vi.mocked(createProject).mock.calls.length === 1) landProject()
      return Promise.reject(offline)
    })
    const projects = useProjectsStore()
    await projects.load()
    const result = await useProjectAdminStore().createProject(shed)
    expect(result).toMatchObject({ status: 'saved', saved: { name: 'Shed' } })
    expect(createProject).toHaveBeenCalledTimes(2)
  })

  it('says a project may exist when both sends get no answer, and keeps its id', async () => {
    vi.mocked(createProject).mockRejectedValue(offline)
    const admin = useProjectAdminStore()
    await expect(admin.createProject(shed)).resolves.toEqual({
      status: 'failed',
      message: PROJECT_MAY_EXIST,
    })
    await admin.createProject(shed)
    await admin.createProject({ ...shed, name: 'Other' })
    const ids = sentIds(createProject)
    expect(ids).toHaveLength(6)
    expect(new Set(ids.slice(0, 4)).size).toBe(1)
    expect(ids[4]).not.toBe(ids[0])
  })

  it('still says it may exist when the second send is refused', async () => {
    vi.mocked(createProject)
      .mockRejectedValueOnce(offline)
      .mockRejectedValueOnce(new ApiError(503, 'busy'))
    const result = await useProjectAdminStore().createProject(shed)
    expect(result).toEqual({ status: 'failed', message: PROJECT_MAY_EXIST })
  })

  it('takes a new id once a create has succeeded, or its id is taken', async () => {
    const admin = useProjectAdminStore()
    vi.mocked(createProject).mockResolvedValueOnce(makeProjectOut({ name: 'Shed' }))
    await admin.createProject(shed)
    vi.mocked(createProject).mockRejectedValueOnce(
      new ApiError(409, 'taken', { code: 'id_unavailable' }),
    )
    await admin.createProject(shed)
    vi.mocked(createProject).mockResolvedValueOnce(makeProjectOut({ name: 'Shed' }))
    await admin.createProject(shed)
    expect(new Set(sentIds(createProject)).size).toBe(3)
  })

  it('sends a column again under the same id, and finds one that landed', async () => {
    vi.mocked(createColumn).mockImplementation(() => {
      const id = String(sentIds(createColumn)[0])
      if (vi.mocked(createColumn).mock.calls.length === 1) {
        db.tables.board_columns = [
          ...(db.tables.board_columns ?? []),
          makeColumn({ id, name: 'Later', position: 4000 }),
        ]
      }
      return Promise.reject(offline)
    })
    const result = await useProjectAdminStore().createColumn(PROJECT_ID, later)
    expect(result).toMatchObject({ status: 'saved', saved: { name: 'Later' } })
    expect(createColumn).toHaveBeenCalledTimes(2)
    expect(new Set(sentIds(createColumn)).size).toBe(1)
  })

  it('says a column may have been added only when it cannot be found', async () => {
    vi.mocked(createColumn).mockRejectedValue(offline)
    const result = await useProjectAdminStore().createColumn(PROJECT_ID, later)
    expect(result).toEqual({ status: 'failed', message: COLUMN_MAY_EXIST })
    expect(createColumn).toHaveBeenCalledTimes(2)
  })

  it('knows of a create that is still on its way', async () => {
    let answer: (saved: ReturnType<typeof makeProjectOut>) => void = () => undefined
    vi.mocked(createProject).mockReturnValue(new Promise((resolve) => (answer = resolve)))
    vi.mocked(createColumn).mockReturnValue(new Promise(() => undefined))
    const admin = useProjectAdminStore()
    const done = admin.createProject(shed)
    expect(admin.isCreatingProject).toBe(true)
    expect(admin.isAddingColumn(PROJECT_ID)).toBe(false)
    admin.createColumn(PROJECT_ID, later).catch(() => undefined)
    expect(admin.isAddingColumn(PROJECT_ID)).toBe(true)
    await vi.waitFor(() => expect(createProject).toHaveBeenCalled())
    answer(makeProjectOut({ name: 'Shed' }))
    await done
    expect(admin.isCreatingProject).toBe(false)
  })
})

describe('quick moves on a slow server', () => {
  type Answer = ReturnType<typeof makeColumnOut>
  const row = (id: string) => (db.tables.board_columns ?? []).find((column) => column.id === id)
  // A new object each time: the board holds the rows it was given.
  const set = (id: string, changes: object): void => {
    db.tables.board_columns = (db.tables.board_columns ?? []).map((column) =>
      column.id === id ? { ...column, ...changes } : column,
    )
  }

  /** Each call waits until answered, then applies the position to the fake database. */
  function slowServer(): { answer: () => Promise<void>; fail: () => Promise<void> } {
    const waiting: { yes: () => void; no: () => void }[] = []
    vi.mocked(updateColumn).mockImplementation((columnId, changes) => {
      const sent = deferred<Answer>()
      waiting.push({
        yes: () => {
          set(columnId, changes)
          sent.resolve(makeColumnOut({ ...row(columnId), ...changes, id: columnId }))
        },
        no: () => sent.reject(new ApiError(503, 'unhealthy')),
      })
      return sent.promise
    })
    const next = async (): Promise<{ yes: () => void; no: () => void }> => {
      await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0))
      const [first] = waiting.splice(0, 1)
      if (!first) throw new Error('nothing sent')
      return first
    }
    return {
      answer: async () => (await next()).yes(),
      fail: async () => (await next()).no(),
    }
  }

  it('shows each move at once and ends in that order', async () => {
    const server = slowServer()
    const admin = useProjectAdminStore()
    const moves = [
      admin.moveColumn(PROJECT_ID, 'done', 'todo'),
      admin.moveColumn(PROJECT_ID, 'done', null),
      admin.moveColumn(PROJECT_ID, 'todo', 'doing'),
    ]
    const shown = ['Done', 'Doing', 'To do']
    expect(names()).toEqual(shown)
    for (const move of moves) {
      await server.answer()
      await move
      expect(names()).toEqual(shown)
    }
  })

  it('works out a queued move from the positions the server renumbered to', async () => {
    const server = slowServer()
    const admin = useProjectAdminStore()
    const first = admin.moveColumn(PROJECT_ID, 'done', 'todo')
    const second = admin.moveColumn(PROJECT_ID, 'done', null)
    await vi.waitFor(() => expect(updateColumn).toHaveBeenCalled())
    // The server renumbers while answering the first one.
    const [sent] = vi.mocked(updateColumn).mock.calls
    if (sent) sent[1].position = 2
    set('todo', { position: 1 })
    set('doing', { position: 3 })
    await server.answer()
    await first
    expect(names()).toEqual(['Done', 'To do', 'Doing'])
    await vi.waitFor(() => expect(updateColumn).toHaveBeenCalledTimes(2))
    expect(updateColumn).toHaveBeenLastCalledWith('done', { position: 1 - 1000 })
    await server.answer()
    await second
    expect(names()).toEqual(['Done', 'To do', 'Doing'])
  })

  it('places a move among the server columns, not those later moves have shuffled', async () => {
    slowServer()
    const admin = useProjectAdminStore()
    admin.moveColumn(PROJECT_ID, 'done', null).catch(() => undefined)
    admin.moveColumn(PROJECT_ID, 'doing', 'done').catch(() => undefined)
    await vi.waitFor(() => expect(updateColumn).toHaveBeenCalled())
    expect(updateColumn).toHaveBeenCalledWith('done', { position: 0 })
  })

  it('keeps the order of a later move when an earlier one fails', async () => {
    const server = slowServer()
    const admin = useProjectAdminStore()
    const first = admin.moveColumn(PROJECT_ID, 'doing', null)
    const second = admin.moveColumn(PROJECT_ID, 'done', 'doing')
    expect(names()).toEqual(['Doing', 'Done', 'To do'])
    await server.fail()
    await first
    // Done still goes right after Doing, which stayed where it was.
    expect(names()).toEqual(['To do', 'Doing', 'Done'])
    await server.answer()
    await second
    expect(names()).toEqual(['To do', 'Doing', 'Done'])
  })
})

describe('telling the user', () => {
  it('counts a save as slow only after a moment, and until it is answered', async () => {
    vi.useFakeTimers()
    const answer = deferred<ReturnType<typeof makeProjectOut>>()
    vi.mocked(updateProject).mockReturnValue(answer.promise)
    const admin = useProjectAdminStore()
    const done = admin.updateProject(PROJECT_ID, { name: 'Home' })
    await vi.advanceTimersByTimeAsync(SLOW_SAVE_MS - 1)
    expect(admin.isSaving).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(admin.isSaving).toBe(true)
    answer.resolve(makeProjectOut({ name: 'Home' }))
    await done
    expect(admin.isSaving).toBe(false)
    vi.useRealTimers()
  })
})
