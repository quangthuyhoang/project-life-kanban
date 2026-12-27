// Tests for the board store's card writes: optimistic changes, rollback, versions and refreshes.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises } from '@vue/test-utils'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
vi.mock('@/lib/supabase', () => ({ supabase: db }))
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  createCard: vi.fn(),
  updateCard: vi.fn(),
  completeCard: vi.fn(),
}))

import { ApiError, completeCard, createCard, updateCard, UserChangedError } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import {
  makeColumn,
  makeFullCard,
  makeMember,
  makeProject,
  PROJECT_ID,
  CARD_ID,
} from '@/stores/board.fixtures'
import type { Card } from '@/api/types'

const OTHER_ID = '44444444-4444-4444-8444-444444444444'

interface Deferred {
  resolve: (card: Card) => void
  reject: (error: unknown) => void
}

/** Holds every call of a client function until the test settles it. */
function hold(fn: typeof updateCard | typeof createCard | typeof completeCard): Deferred[] {
  const calls: Deferred[] = []
  vi.mocked(fn).mockImplementation(
    () => new Promise<Card>((resolve, reject) => calls.push({ resolve, reject })),
  )
  return calls
}

const conflict = new ApiError(409, 'conflict', { code: 'version_conflict', current_version: 9 })

function signInAs(id: string): void {
  Object.assign(useAuthStore(), { session: { user: { id } } })
}

function shown(cardId = CARD_ID) {
  return useBoardStore().findCard(cardId)
}

function titles(columnId: string): string[] {
  return (useBoardStore().cardsByColumn.get(columnId) ?? []).map((card) => card.title)
}

async function loaded() {
  const board = useBoardStore()
  await board.load(PROJECT_ID)
  return board
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  db.reset()
  db.tables.projects = [{ ...makeProject() }]
  db.tables.project_members = [makeMember('u1', 'Ann', 'editor')]
  db.tables.board_columns = [
    makeColumn(),
    makeColumn({ id: 'doing', name: 'Doing', category: 'in_progress', position: 2 }),
    makeColumn({ id: 'done', name: 'Done', category: 'done', position: 3 }),
  ]
  db.tables.cards = [
    { ...makeFullCard() },
    { ...makeFullCard({ id: OTHER_ID, title: 'Other', position: 2 }) },
  ]
  signInAs('u1')
})

describe('board store writes', () => {
  it("reads the user's own role", async () => {
    const board = await loaded()
    expect(board.state.status === 'ready' && board.state.role).toBe('editor')
  })

  it('shows a change at once, then takes the server card', async () => {
    const calls = hold(updateCard)
    const board = await loaded()
    const result = board.updateCard(CARD_ID, { title: 'New' })
    expect(shown()?.title).toBe('New')
    await flushPromises()
    expect(updateCard).toHaveBeenCalledWith(CARD_ID, { title: 'New', version: 1 })
    calls[0]?.resolve(makeFullCard({ title: 'New (server)', version: 2 }))
    expect(await result).toMatchObject({ status: 'saved' })
    expect(shown()).toMatchObject({ title: 'New (server)', version: 2 })
  })

  it('on failure puts back only what that write changed', async () => {
    const calls = hold(updateCard)
    const board = await loaded()
    const first = board.updateCard(CARD_ID, { priority: 3 })
    const second = board.updateCard(OTHER_ID, { title: 'Other renamed' })
    // Meanwhile a refresh brings somebody else's title for the first card.
    db.tables.cards = [
      { ...makeFullCard({ title: 'Theirs', version: 2 }) },
      { ...makeFullCard({ id: OTHER_ID, title: 'Other', position: 2 }) },
    ]
    await board.load(PROJECT_ID)
    calls[0]?.reject(new ApiError(0, 'Network error'))
    expect(await first).toEqual({
      status: 'failed',
      message: 'Could not reach the server, so this may not have been saved.',
    })
    expect(shown()).toMatchObject({ title: 'Theirs', priority: 0 })
    expect(shown(OTHER_ID)?.title).toBe('Other renamed')
    calls[1]?.resolve(makeFullCard({ id: OTHER_ID, title: 'Other renamed', version: 2 }))
    await second
  })

  it('is not undone by a refresh that was read before the answer and arrives after it', async () => {
    vi.mocked(updateCard).mockResolvedValue(makeFullCard({ title: 'Mine', version: 2 }))
    const board = await loaded()
    let release = (): void => undefined
    db.intercept = (request) => {
      if (request.table !== 'cards') return null
      const stale = db.answer(request)
      return new Promise((resolve) => (release = () => resolve(stale)))
    }
    const refresh = board.load(PROJECT_ID)
    await board.updateCard(CARD_ID, { title: 'Mine' })
    release()
    await refresh
    expect(shown()?.title).toBe('Mine')
  })

  it('keeps a card created while an older read was under way', async () => {
    vi.mocked(createCard).mockResolvedValue(
      makeFullCard({ id: 'new', title: 'Added', position: 1000 }),
    )
    const board = await loaded()
    let release = (): void => undefined
    db.intercept = (request) => {
      if (request.table !== 'cards') return null
      const stale = db.answer(request)
      return new Promise((resolve) => (release = () => resolve(stale)))
    }
    const refresh = board.load(PROJECT_ID)
    await board.createCard(PROJECT_ID, 'todo', 'Added')
    release()
    await refresh
    expect(titles('todo')).toContain('Added')
  })

  it('sends the second of two quick writes with the version the first returned', async () => {
    const calls = hold(updateCard)
    const board = await loaded()
    const first = board.updateCard(CARD_ID, { title: 'A' }, 1)
    const second = board.moveCard(CARD_ID, 'doing', { version: 1 })
    await flushPromises()
    expect(updateCard).toHaveBeenCalledTimes(1)
    calls[0]?.resolve(makeFullCard({ title: 'A', version: 2 }))
    await first
    await flushPromises()
    expect(updateCard).toHaveBeenLastCalledWith(CARD_ID, { column_id: 'doing', version: 2 })
    calls[1]?.resolve(makeFullCard({ title: 'A', column_id: 'doing', version: 3 }))
    await second
    // And later writes based on the first version still count as following our own.
    vi.mocked(completeCard).mockResolvedValue(
      makeFullCard({ title: 'A', column_id: 'done', version: 4 }),
    )
    await board.completeCard(CARD_ID, 1)
    expect(completeCard).toHaveBeenCalledWith(CARD_ID, 3)
  })

  it("never advances a version past somebody else's change", async () => {
    vi.mocked(updateCard).mockRejectedValue(conflict)
    const board = await loaded()
    db.tables.cards = [{ ...makeFullCard({ title: 'Theirs', version: 2 }) }]
    await board.load(PROJECT_ID)
    await board.updateCard(CARD_ID, { title: 'Mine' }, 1)
    expect(updateCard).toHaveBeenCalledWith(CARD_ID, { title: 'Mine', version: 1 })
  })

  it.each([
    ['a conflict', conflict],
    ['a 403', new ApiError(403, 'no', { code: 'forbidden' })],
  ])('reads the card again after %s', async (_name, error) => {
    vi.mocked(updateCard).mockRejectedValue(error)
    const board = await loaded()
    db.tables.cards = [{ ...makeFullCard({ title: 'Theirs', version: 2 }) }]
    const result = await board.updateCard(CARD_ID, { title: 'Mine' })
    expect(result).toMatchObject({ status: 'failed', current: { title: 'Theirs', version: 2 } })
    expect(shown()?.title).toBe('Theirs')
  })

  it('drops a card that turns out to be gone', async () => {
    vi.mocked(updateCard).mockRejectedValue(new ApiError(404, 'no', { code: 'not_found' }))
    const board = await loaded()
    db.tables.cards = []
    expect(await board.updateCard(CARD_ID, { title: 'x' })).toMatchObject({ current: null })
    expect(shown()).toBeUndefined()
  })

  it('stays silent and undoes nothing when the user changed', async () => {
    vi.mocked(updateCard).mockRejectedValue(new UserChangedError())
    const board = await loaded()
    expect(await board.updateCard(CARD_ID, { title: 'Mine' })).toEqual({ status: 'abandoned' })
    expect(shown()?.title).toBe('Mine')
  })

  it('never sends a queued write as the next user', async () => {
    const calls = hold(updateCard)
    const board = await loaded()
    const first = board.updateCard(CARD_ID, { title: 'A' })
    const second = board.updateCard(CARD_ID, { priority: 2 })
    await flushPromises()
    signInAs('u2')
    calls[0]?.reject(new UserChangedError())
    expect(await first).toEqual({ status: 'abandoned' })
    expect(await second).toEqual({ status: 'abandoned' })
    expect(updateCard).toHaveBeenCalledTimes(1)
  })

  it('previews a move at the end of the column, and completion', async () => {
    hold(updateCard)
    hold(completeCard)
    db.tables.cards = [
      { ...makeFullCard() },
      { ...makeFullCard({ id: OTHER_ID, column_id: 'doing', position: 5000 }) },
    ]
    const board = await loaded()
    void board.moveCard(CARD_ID, 'doing')
    expect(shown()).toMatchObject({ column_id: 'doing', position: 6000, completed_at: null })
    void board.completeCard(OTHER_ID)
    expect(shown(OTHER_ID)?.column_id).toBe('done')
    expect(shown(OTHER_ID)?.completed_at).not.toBeNull()
  })

  it('reads the board again after placing a card, as the column may have been renumbered', async () => {
    const board = await loaded()
    vi.mocked(updateCard).mockImplementation(async () => {
      const mine = makeFullCard({ position: 1000, version: 3 })
      db.tables.cards = [
        { ...mine },
        { ...makeFullCard({ id: OTHER_ID, title: 'Other', position: 2000, version: 2 }) },
      ]
      return mine
    })
    await board.moveCard(CARD_ID, 'todo', { position: 2 })
    await flushPromises()
    expect(shown()?.position).toBe(1000)
    expect(shown(OTHER_ID)).toMatchObject({ position: 2000, version: 2 })
  })

  it('shows new cards at the end at once and creates them in order', async () => {
    const calls = hold(createCard)
    const board = await loaded()
    const first = board.createCard(PROJECT_ID, 'todo', 'One')
    const second = board.createCard(PROJECT_ID, 'todo', 'Two')
    expect(titles('todo')).toEqual(['Fix the gate', 'Other', 'One', 'Two'])
    await flushPromises()
    expect(createCard).toHaveBeenCalledTimes(1)
    calls[0]?.resolve(makeFullCard({ id: 'n1', title: 'One', position: 1002 }))
    await first
    await flushPromises()
    calls[1]?.reject(new ApiError(0, 'Network error'))
    await second
    expect(titles('todo')).toEqual(['Fix the gate', 'Other', 'One'])
  })

  it('cannot write a card that has not been created yet', async () => {
    hold(createCard)
    const board = await loaded()
    void board.createCard(PROJECT_ID, 'todo', 'One')
    const pending = board.cards.find((card) => card.title === 'One')
    expect(await board.moveCard(pending?.id ?? '', 'doing')).toMatchObject({ status: 'failed' })
    expect(updateCard).not.toHaveBeenCalled()
  })
})
