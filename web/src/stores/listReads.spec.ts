// Tests for the time limits on the lists the screens load: a read that is never answered fails, and
// one that is merely slow still arrives.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ supabase: { rpc, from: db.from } }))

import { LIST_TIMEOUT_MS } from '@/lib/timeout'
import { useActivityStore } from '@/stores/activity'
import { useAuthStore } from '@/stores/auth'
import {
  makeCard,
  makeColumn,
  makeProject,
  PROJECT_ID,
  type FakeRequest,
  type FakeResponse,
} from '@/stores/board.fixtures'
import { useBoardStore } from '@/stores/board'
import { useCommentsStore } from '@/stores/comments'
import { useProjectsStore } from '@/stores/projects'
import { useTodayStore } from '@/stores/today'
import { candidate } from '@/stores/today.fixtures'

/** Longer than a slow connection may take, and well within the limit. */
const SLOW_MS = 12_000

const never = <T>(): Promise<T> => new Promise<T>(() => undefined)
const later = <T>(value: T, ms: number): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms))

/** Every read of `table` (or every read) takes `ms`, or is never answered. */
function slow(ms: number | null, table?: string): void {
  db.intercept = (request: FakeRequest): Promise<FakeResponse> | null => {
    if (table !== undefined && request.table !== table) return null
    return ms === null ? never() : later(db.answer(request), ms)
  }
}

function rpcTakes(ms: number | null): void {
  const response = { data: [candidate({})], error: null }
  rpc.mockImplementation(() => (ms === null ? never() : later(response, ms)))
}

/** How a load ended, or 'waiting' after `ms`. */
async function after<T>(ms: number, load: Promise<T>): Promise<T | 'waiting'> {
  let result: T | 'waiting' = 'waiting'
  load.then((value) => (result = value)).catch(() => undefined)
  await vi.advanceTimersByTimeAsync(ms)
  return result
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  setActivePinia(createPinia())
  db.reset()
  db.tables.projects = [{ ...makeProject(), project_members: [] }]
  db.tables.board_columns = [makeColumn()]
  db.tables.cards = [makeCard()]
  Object.assign(useAuthStore(), { session: { user: { id: 'u1' } } })
})
afterEach(() => vi.useRealTimers())

describe('a list read that is never answered', () => {
  it.each(['projects', 'project_members', 'board_columns', 'cards'])(
    'fails the board load: %s',
    async (table) => {
      slow(null, table)
      expect(await after(LIST_TIMEOUT_MS, useBoardStore().load(PROJECT_ID))).toBe(false)
    },
  )

  it('fails the Today load, keeping the list on screen', async () => {
    const today = useTodayStore()
    rpcTakes(0)
    await after(1, today.load())
    rpcTakes(null)
    expect(await after(LIST_TIMEOUT_MS, today.load())).toBe(false)
    expect(today.items).toHaveLength(1)
  })

  it('ends the reads of the week and of the roles', async () => {
    const today = useTodayStore()
    rpcTakes(null)
    slow(null)
    const extras = Promise.all([today.loadProgress(), today.loadRoles()]).then(() => 'ended')
    expect(await after(LIST_TIMEOUT_MS, extras)).toBe('ended')
  })

  it('fails the Projects load', async () => {
    slow(null)
    expect(await after(LIST_TIMEOUT_MS, useProjectsStore().load())).toBe(false)
  })

  it('fails the comments load', async () => {
    slow(null)
    expect(await after(LIST_TIMEOUT_MS, useCommentsStore().load('c1'))).toBe(false)
  })

  it.each(['card_events', 'board_columns', 'project_members'])(
    'fails the activity load: %s',
    async (table) => {
      slow(null, table)
      const scope = { projectId: PROJECT_ID, cardId: null }
      expect(await after(LIST_TIMEOUT_MS, useActivityStore().load(scope))).toBe(false)
    },
  )

  it('ends the read of the latest activity', async () => {
    slow(null)
    const ended = useActivityStore()
      .loadLatest()
      .then(() => 'ended')
    expect(await after(LIST_TIMEOUT_MS, ended)).toBe('ended')
  })
})

describe('a list read that takes 12 s every time', () => {
  it('still loads the board, twice over', async () => {
    slow(SLOW_MS)
    const board = useBoardStore()
    expect(await after(SLOW_MS, board.load(PROJECT_ID))).toBe(true)
    expect(await after(SLOW_MS, board.load(PROJECT_ID))).toBe(true)
    expect(board.state.status).toBe('ready')
  })

  it('still loads Today and Projects', async () => {
    rpcTakes(SLOW_MS)
    slow(SLOW_MS)
    expect(await after(SLOW_MS, useTodayStore().load())).toBe(true)
    expect(await after(SLOW_MS, useProjectsStore().load())).toBe(true)
  })

  it('still loads comments and activity', async () => {
    slow(SLOW_MS)
    expect(await after(SLOW_MS, useCommentsStore().load('c1'))).toBe(true)
    const scope = { projectId: PROJECT_ID, cardId: null }
    expect(await after(SLOW_MS, useActivityStore().load(scope))).toBe(true)
  })
})
