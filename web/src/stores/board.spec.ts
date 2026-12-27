// Tests for the board store: ordering, paging, not-found vs error, refresh and switching.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
vi.mock('@/lib/supabase', () => ({ supabase: db }))

import { useBoardStore } from '@/stores/board'
import {
  makeCard,
  makeColumn,
  makeProject,
  OTHER_PROJECT_ID,
  PROJECT_ID,
  type FakeRequest,
  type FakeResponse,
} from '@/stores/board.fixtures'

const FAILED: FakeResponse = { data: null, error: new Error('boom'), count: null }

function titles(columnId: string): string[] {
  return (useBoardStore().cardsByColumn.get(columnId) ?? []).map((card) => card.title)
}

function readyProjectName(): string | null {
  const { state } = useBoardStore()
  return state.status === 'ready' ? state.project.name : null
}

/** Holds back every request for one project until `release` is called. */
function holdProject(projectId: string): { release: () => void } {
  const held: (() => void)[] = []
  db.intercept = (request: FakeRequest) => {
    const id = request.filters.project_id ?? request.filters.id
    if (id !== projectId) return null
    return new Promise((resolve) => held.push(() => resolve(db.answer(request))))
  }
  return { release: () => held.splice(0).forEach((resume) => resume()) }
}

beforeEach(() => {
  setActivePinia(createPinia())
  db.reset()
  db.tables.projects = [
    { ...makeProject() },
    { ...makeProject({ id: OTHER_PROJECT_ID, name: 'Work' }) },
  ]
  db.tables.board_columns = [makeColumn()]
  db.tables.cards = [makeCard()]
})

describe('board store', () => {
  it('orders cards by position then id within each column', async () => {
    db.tables.cards = [
      makeCard({ id: 'c3', title: 'third', position: 2 }),
      makeCard({ id: 'c2', title: 'second', position: 1 }),
      makeCard({ id: 'c1', title: 'first', position: 1 }),
      makeCard({ id: 'c4', title: 'elsewhere', column_id: 'done' }),
    ]
    await useBoardStore().load(PROJECT_ID)
    expect(titles('todo')).toEqual(['first', 'second', 'third'])
    expect(titles('done')).toEqual(['elsewhere'])
  })

  it('asks for ordered columns and cards, with versions and without bodies', async () => {
    await useBoardStore().load(PROJECT_ID)
    const columns = db.requests.find((request) => request.table === 'board_columns')
    const cards = db.requests.find((request) => request.table === 'cards')
    expect(columns?.order).toEqual(['position', 'id'])
    expect(cards?.order).toEqual(['position', 'id'])
    expect(cards?.columns).toContain('version')
    expect(cards?.columns).not.toContain('body_md')
  })

  it.each([
    [1000, 3],
    [500, 5],
  ])('loads all 2001 cards when a response holds %i rows', async (maxRows, pages) => {
    db.maxRows = maxRows
    db.tables.cards = Array.from({ length: 2001 }, (_, i) =>
      makeCard({ id: `c${String(i).padStart(4, '0')}`, position: i }),
    )
    await useBoardStore().load(PROJECT_ID)
    expect(titles('todo')).toHaveLength(2001)
    expect(db.requests.filter((request) => request.table === 'cards')).toHaveLength(pages)
  })

  it('fails rather than truncating when a later page fails', async () => {
    db.maxRows = 1
    db.tables.cards = [makeCard(), makeCard({ id: 'c2' })]
    db.intercept = (request) => (request.range?.[0] === 1 ? Promise.resolve(FAILED) : null)
    await useBoardStore().load(PROJECT_ID)
    expect(useBoardStore().state.status).toBe('error')
  })

  it('reports not-found when the project returns no row', async () => {
    db.tables.projects = []
    await useBoardStore().load(PROJECT_ID)
    expect(useBoardStore().state.status).toBe('not-found')
  })

  it('reports not-found for a malformed id without querying', async () => {
    await useBoardStore().load('nope')
    expect(useBoardStore().state.status).toBe('not-found')
    expect(db.requests).toHaveLength(0)
  })

  it('reports an error, not not-found, when a query fails', async () => {
    db.intercept = () => Promise.resolve(FAILED)
    await useBoardStore().load(PROJECT_ID)
    expect(useBoardStore().state.status).toBe('error')
  })

  it('keeps the board on screen while refreshing and when the refresh fails', async () => {
    const board = useBoardStore()
    await board.load(PROJECT_ID)
    db.intercept = () => Promise.resolve(FAILED)
    const refresh = board.load(PROJECT_ID)
    expect(board.state.status).toBe('ready')
    await refresh
    expect(titles('todo')).toEqual(['Fix the gate'])
  })

  it('drops the previous board as soon as another one is requested', async () => {
    const board = useBoardStore()
    await board.load(PROJECT_ID)
    db.intercept = () => Promise.resolve(FAILED)
    const next = board.load(OTHER_PROJECT_ID)
    expect(board.state.status).toBe('loading')
    expect(titles('todo')).toEqual([])
    await next
    expect(board.state.status).toBe('error')
  })

  it('ignores a slow earlier board that resolves after a later one', async () => {
    const slow = holdProject(PROJECT_ID)
    const board = useBoardStore()
    const first = board.load(PROJECT_ID)
    await board.load(OTHER_PROJECT_ID)
    slow.release()
    await first
    expect(readyProjectName()).toBe('Work')
  })

  it('ignores a slow earlier board that fails after a later one', async () => {
    let fail = (): void => undefined
    db.intercept = (request) =>
      request.table === 'projects' && request.filters.id === PROJECT_ID
        ? new Promise((resolve) => (fail = () => resolve(FAILED)))
        : null
    const board = useBoardStore()
    const first = board.load(PROJECT_ID)
    await board.load(OTHER_PROJECT_ID)
    fail()
    await first
    expect(readyProjectName()).toBe('Work')
  })

  it("leaves out other projects' columns and cards", async () => {
    db.tables.board_columns = [
      makeColumn(),
      makeColumn({ id: 'theirs', project_id: OTHER_PROJECT_ID }),
    ]
    db.tables.cards = [
      makeCard(),
      makeCard({ id: 'c9', title: 'Theirs', project_id: OTHER_PROJECT_ID }),
    ]
    const board = useBoardStore()
    await board.load(PROJECT_ID)
    expect(
      board.state.status === 'ready' && board.state.columns.map((column) => column.id),
    ).toEqual(['todo'])
    expect(titles('todo')).toEqual(['Fix the gate'])
  })

  it('treats the same id in upper case as the board already shown', async () => {
    const id = 'abcdefab-abcd-4abc-8abc-abcdefabcdef'
    db.tables.projects = [{ ...makeProject({ id, name: 'Lettered' }) }]
    const board = useBoardStore()
    await board.load(id)
    const refresh = board.load(id.toUpperCase())
    expect(readyProjectName()).toBe('Lettered')
    await refresh
    expect(readyProjectName()).toBe('Lettered')
  })

  it('ignores a slow earlier board when the later id is malformed', async () => {
    const slow = holdProject(PROJECT_ID)
    const board = useBoardStore()
    const first = board.load(PROJECT_ID)
    await board.load('nope')
    slow.release()
    await first
    expect(board.state.status).toBe('not-found')
  })
})
