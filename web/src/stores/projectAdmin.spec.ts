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

import { ApiError, createColumn, updateColumn, updateProject, UserChangedError } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import { useProjectAdminStore } from '@/stores/projectAdmin'
import { useProjectsStore } from '@/stores/projects'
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
  it('shows the name and colour at once and keeps the saved ones', async () => {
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
    const done = useProjectAdminStore().updateColumn(PROJECT_ID, 'doing', { position: 0 })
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
    await useProjectAdminStore().createColumn(PROJECT_ID, { name: 'Later', category: 'backlog' })
    expect(names()).toEqual(['To do', 'Doing', 'Done', 'Later'])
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
