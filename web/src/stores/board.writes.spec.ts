// Tests for the board store's card writes: optimistic changes, rollback, versions and refreshes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { READ_TIMEOUT_MS } from '@/lib/timeout'
import { isPendingCard, useBoardStore } from '@/stores/board'
import { SLOW_SAVE_MS } from '@/stores/cardWrites'
import {
  makeColumn,
  makeFullCard,
  makeMember,
  makeProject,
  PROJECT_ID,
  CARD_ID,
  OTHER_PROJECT_ID,
  type FakeRequest,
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
    expect(await first).toMatchObject({
      status: 'failed',
      message: 'Could not reach the server, so this may not have been saved.',
      current: { title: 'Theirs', version: 2 },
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

/** Holds back one read of the cards list, answering with what the table held when it was asked. */
function holdCardList(rows?: () => void): () => void {
  let release = (): void => undefined
  db.intercept = (request: FakeRequest) => {
    if (request.table !== 'cards' || request.isSingle) return null
    db.intercept = null
    const answer = (): unknown => db.answer(request)
    const stale = rows ? null : answer()
    return new Promise((resolve) => (release = () => resolve((stale ?? answer()) as never)))
  }
  return () => release()
}

describe('which copy of a card wins', () => {
  it('never lets an older answer replace a newer card', async () => {
    const calls = hold(updateCard)
    const board = await loaded()
    const result = board.updateCard(CARD_ID, { title: 'Mine' })
    await flushPromises()
    db.tables.cards = [{ ...makeFullCard({ title: 'Theirs, later', version: 3 }) }]
    await board.load(PROJECT_ID)
    calls[0]?.resolve(makeFullCard({ title: 'Mine', version: 2 }))
    await result
    expect(shown()).toMatchObject({ title: 'Theirs, later', version: 3 })
  })

  it('never lets an answer beat a newer card from a load that was under way', async () => {
    vi.mocked(updateCard).mockResolvedValue(makeFullCard({ title: 'Mine', version: 2 }))
    const board = await loaded()
    const release = holdCardList(() => undefined)
    const refresh = board.load(PROJECT_ID)
    await board.updateCard(CARD_ID, { title: 'Mine' })
    db.tables.cards = [{ ...makeFullCard({ title: 'Theirs, later', version: 3 }) }]
    release()
    await refresh
    expect(shown()?.title).toBe('Theirs, later')
  })

  it("keeps an answer for one project out of another's board", async () => {
    const calls = hold(updateCard)
    const board = await loaded()
    db.tables.projects?.push({ ...makeProject({ id: OTHER_PROJECT_ID, name: 'Work' }) })
    const result = board.updateCard(CARD_ID, { title: 'Mine' })
    await flushPromises()
    const release = holdCardList()
    const next = board.load(OTHER_PROJECT_ID)
    calls[0]?.resolve(makeFullCard({ title: 'Mine', version: 2 }))
    await result
    release()
    await next
    expect(board.cards).toEqual([])
  })

  it("never adds a late answer to another project's board", async () => {
    const calls = hold(updateCard)
    const board = await loaded()
    db.tables.projects?.push({ ...makeProject({ id: OTHER_PROJECT_ID, name: 'Work' }) })
    const result = board.updateCard(CARD_ID, { title: 'Mine' })
    await flushPromises()
    await board.load(OTHER_PROJECT_ID)
    calls[0]?.resolve(makeFullCard({ title: 'Mine', version: 2 }))
    await result
    expect(board.cards).toEqual([])
  })

  it.each([
    ['an add', 'Your role in this project does not let you add cards.'],
    ['a change to a card', 'You are not allowed to do that now. The card may have been moved.'],
  ])('says what was refused for %s', async (what, message) => {
    const refused = new ApiError(403, 'no', { code: 'forbidden' })
    vi.mocked(createCard).mockRejectedValue(refused)
    vi.mocked(updateCard).mockRejectedValue(refused)
    const board = await loaded()
    const result =
      what === 'an add'
        ? await board.createCard(PROJECT_ID, 'todo', 'New')
        : await board.updateCard(CARD_ID, { title: 'Mine' })
    expect(result).toMatchObject({ status: 'failed', message })
  })

  it('reads the role again after a 403', async () => {
    vi.mocked(updateCard).mockRejectedValue(new ApiError(403, 'no', { code: 'forbidden' }))
    const board = await loaded()
    db.tables.project_members = [makeMember('u1', 'Ann', 'viewer')]
    await board.updateCard(CARD_ID, { title: 'x' })
    await flushPromises()
    expect(board.state.status === 'ready' && board.state.role).toBe('viewer')
  })
})

describe('which version a write is sent on', () => {
  it("does not count a completion that brought others' edits as our own version", async () => {
    vi.mocked(completeCard).mockResolvedValue(
      makeFullCard({ column_id: 'done', title: 'Theirs', version: 5 }),
    )
    vi.mocked(updateCard).mockRejectedValue(conflict)
    const board = await loaded()
    await board.completeCard(CARD_ID, 1)
    await board.updateCard(CARD_ID, { title: 'Mine' }, 1)
    expect(updateCard).toHaveBeenCalledWith(CARD_ID, { title: 'Mine', version: 1 })
  })

  it('never advances a form past a write made before it read the card', async () => {
    const calls = hold(updateCard)
    const board = await loaded()
    await board.readCard(CARD_ID)
    const first = board.updateCard(CARD_ID, { body_md: 'saved paragraph' }, 1)
    // The sheet is closed and opened again: what it reads does not have that paragraph.
    await board.readCard(CARD_ID)
    void board.updateCard(CARD_ID, { body_md: 'second thought' }, 1)
    await flushPromises()
    calls[0]?.resolve(makeFullCard({ body_md: 'saved paragraph', version: 2 }))
    await first
    await flushPromises()
    expect(updateCard).toHaveBeenLastCalledWith(CARD_ID, { body_md: 'second thought', version: 1 })
  })

  it('advances a board gesture past every write of our own', async () => {
    vi.mocked(updateCard).mockResolvedValue(makeFullCard({ version: 2 }))
    const board = await loaded()
    await board.updateCard(CARD_ID, { title: 'x' }, 1)
    await board.readCard(CARD_ID)
    await board.moveCard(CARD_ID, 'doing')
    expect(updateCard).toHaveBeenLastCalledWith(CARD_ID, { column_id: 'doing', version: 2 })
  })
})

describe('a write that gets no answer', () => {
  const lost = new ApiError(0, 'Timed out')

  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows what did land', async () => {
    const calls = hold(updateCard)
    const board = await loaded()
    const result = board.updateCard(CARD_ID, { title: 'Mine' })
    await flushPromises()
    db.tables.cards = [{ ...makeFullCard({ title: 'Mine', version: 2 }) }]
    calls[0]?.reject(lost)
    expect(await result).toMatchObject({ status: 'failed', current: { title: 'Mine' } })
    expect(shown()).toMatchObject({ title: 'Mine', version: 2 })
  })

  it('rolls back what did not, and sends the next write', async () => {
    const calls = hold(updateCard)
    hold(completeCard)
    const board = await loaded()
    const first = board.updateCard(CARD_ID, { title: 'Mine' })
    void board.completeCard(CARD_ID)
    await flushPromises()
    calls[0]?.reject(lost)
    await first
    await flushPromises()
    expect(shown()?.title).toBe('Fix the gate')
    expect(completeCard).toHaveBeenCalledWith(CARD_ID, 1)
  })

  it('gives up on reading the card again, and rolls back', async () => {
    vi.mocked(updateCard).mockRejectedValue(lost)
    const board = await loaded()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    db.intercept = () => new Promise(() => undefined)
    const result = board.updateCard(CARD_ID, { title: 'Mine' })
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS)
    expect(await result).toEqual({
      status: 'failed',
      code: null,
      message: 'Could not reach the server, so this may not have been saved.',
    })
    expect(shown()?.title).toBe('Fix the gate')
  })

  it('points out a save that takes longer than a moment', async () => {
    const calls = hold(updateCard)
    const board = await loaded()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const result = board.updateCard(CARD_ID, { title: 'Mine' })
    await vi.advanceTimersByTimeAsync(SLOW_SAVE_MS - 1)
    expect([...board.savingIds]).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect([...board.savingIds]).toEqual([CARD_ID])
    calls[0]?.resolve(makeFullCard({ version: 2 }))
    await result
    expect([...board.savingIds]).toEqual([])
  })
})

describe('adding under a client id', () => {
  const lost = new ApiError(0, 'Network error')
  const NEW_ID = '66666666-6666-4666-8666-666666666666'

  it('uses the id from the start and sends it', async () => {
    const calls = hold(createCard)
    const board = await loaded()
    void board.createCard(PROJECT_ID, 'todo', 'One', NEW_ID)
    expect(shown(NEW_ID)).toMatchObject({ title: 'One', isPending: true })
    expect(isPendingCard(NEW_ID)).toBe(true)
    await flushPromises()
    expect(createCard).toHaveBeenCalledWith(PROJECT_ID, {
      id: NEW_ID,
      title: 'One',
      column_id: 'todo',
    })
    calls[0]?.resolve(makeFullCard({ id: NEW_ID, title: 'One' }))
    await flushPromises()
    expect(isPendingCard(NEW_ID)).toBe(false)
    expect(titles('todo').filter((title) => title === 'One')).toHaveLength(1)
  })

  it('counts a lost answer as saved when the card is there', async () => {
    vi.mocked(createCard).mockRejectedValue(lost)
    const board = await loaded()
    db.tables.cards?.push({ ...makeFullCard({ id: NEW_ID, title: 'One', position: 1002 }) })
    expect(await board.createCard(PROJECT_ID, 'todo', 'One', NEW_ID)).toMatchObject({
      status: 'saved',
    })
  })
})
