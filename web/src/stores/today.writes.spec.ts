// Tests for the Today store's writes: what is shown, what is sent and in what order, failures, lost
// answers, a change of user, and Undo. The API client and Supabase are faked.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { Session } from '@supabase/supabase-js'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ supabase: { rpc, from: db.from } }))
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  getMe: vi.fn(),
  pinToday: vi.fn(),
  unpinToday: vi.fn(),
  finishToday: vi.fn(),
  moveToTomorrow: vi.fn(),
  updateCard: vi.fn(),
  // The real one would ask whatever listens on the API's port.
  getHealth: vi.fn(),
}))

import {
  ApiError,
  finishToday,
  getHealth,
  getMe,
  moveToTomorrow,
  pinToday,
  unpinToday,
  updateCard,
} from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import { useFailuresStore } from '@/stores/failures'
import { SLOW_SAVE_MS } from '@/stores/writeQueue'
import { useTodayStore } from '@/stores/today'
import { candidate } from '@/stores/today.fixtures'
import type { TodayCandidate, TodayCard } from '@/api/types'

// Noon on December 26 in Chicago, the profile's timezone.
const CARD = { projectId: 'p1', title: 'Order boxes' }
const NOW = new Date('2026-12-26T18:00:00Z')
const DAY = '2026-12-26'
const NEXT = '2026-12-27'
const EARLIER = '2026-12-22'
const DUE = '2026-12-26T21:00:00+00:00'
const DUE_NEXT = '2026-12-27T21:00:00+00:00'

const lost = new ApiError(0, 'Timed out')
const conflict = new ApiError(409, 'conflict', { code: 'version_conflict' })

/** What the app has been told was not saved. */
const failed = () => useFailuresStore().list

/** Every write in the order it reached the API. */
let sent: unknown[][] = []

function answer(version: number, extra: Record<string, unknown> = {}): TodayCard {
  return { item: { day: DAY }, card: { version, due_at: null, ...extra } } as TodayCard
}

function cardRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'a',
    column_id: 'col1',
    position: 7,
    due_at: null,
    completed_at: null,
    version: 1,
    ...overrides,
  }
}

const pinRow = (day: string, rank: number, done_at: string | null = null) => ({
  card_id: 'a',
  day,
  rank,
  done_at,
})

/** The next call of `mock` stays open until answered or failed. */
function hold<T>(mock: { mockReturnValueOnce: (value: Promise<T>) => unknown }) {
  let settle: { resolve: (value: T) => void; reject: (error: unknown) => void } = {
    resolve: () => undefined,
    reject: () => undefined,
  }
  mock.mockReturnValueOnce(new Promise<T>((resolve, reject) => (settle = { resolve, reject })))
  return {
    resolve: (value: T) => settle.resolve(value),
    reject: (error: unknown) => settle.reject(error),
  }
}

function serves(...rows: TodayCandidate[]): void {
  rpc.mockImplementation((name: string) =>
    Promise.resolve({ data: name === 'today_candidates' ? rows : [], error: null }),
  )
}

async function loaded(...rows: TodayCandidate[]) {
  serves(...rows)
  const store = useTodayStore()
  await Promise.all([store.load(), store.loadRoles()])
  return store
}

const shown = (store: ReturnType<typeof useTodayStore>): string[] =>
  store.items.map((row) => `${row.card_id}${row.done_at === null ? '' : '✓'}`)

const a = (overrides: Partial<TodayCandidate> = {}) => candidate({ card_id: 'a', ...overrides })
const b = candidate({ card_id: 'b', title: 'Bravo' })
const c = candidate({ card_id: 'c', title: 'Charlie' })

function asRole(role: string): void {
  db.tables.project_members = [{ project_id: 'p1', user_id: 'u1', role }]
}

function signIn(id: string): void {
  useAuthStore().session = { access_token: id, user: { id } } as Session
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  setActivePinia(createPinia())
  vi.resetAllMocks()
  db.reset()
  db.tables.cards = [cardRow()]
  db.tables.today_items = []
  asRole('owner')
  signIn('u1')
  sent = []
  vi.mocked(getMe).mockResolvedValue({ timezone: 'America/Chicago' } as never)
  vi.mocked(getHealth).mockResolvedValue('online')
  vi.mocked(finishToday).mockImplementation((...args) => {
    sent.push(['done', ...args])
    return Promise.resolve(answer(args[2] + 1))
  })
  vi.mocked(moveToTomorrow).mockImplementation((...args) => {
    sent.push(['tomorrow', ...args])
    return Promise.resolve(answer(args[2]))
  })
  vi.mocked(pinToday).mockImplementation((body) => {
    sent.push(['pin', body.day, body.card_id, body.rank])
    return Promise.resolve({ ...body, rank: body.rank ?? 1, done_at: null })
  })
  vi.mocked(unpinToday).mockImplementation((...args) => {
    sent.push(['unpin', ...args])
    return Promise.resolve()
  })
  vi.mocked(updateCard).mockImplementation((...args) => {
    sent.push(['patch', ...args])
    return Promise.resolve({ version: args[1].version + 1 } as never)
  })
})

describe('done', () => {
  it('checks the card off in place at once, and sends the version on the list', async () => {
    const store = await loaded(b, a({ version: 4 }), c)
    db.tables.cards = [cardRow({ version: 4 })]
    const request = hold(vi.mocked(finishToday))

    const finishing = store.finish('a')

    expect(shown(store)).toEqual(['b', 'a✓', 'c'])
    expect(store.notice).toMatchObject({ canUndo: true })
    await flushPromises()
    request.resolve(answer(5))
    await finishing
    expect(finishToday).toHaveBeenCalledWith(DAY, 'a', 4, 1000)
  })

  it('keeps the card where it was when the server lists it elsewhere afterwards', async () => {
    const store = await loaded(b, a(), c)
    serves(a({ done_at: NOW.toISOString(), rank: 1 }), b, c)
    await store.finish('a')
    await flushPromises()
    expect(shown(store)).toEqual(['b', 'a✓', 'c'])
  })

  it('is not undone by a refresh that started before it was answered', async () => {
    const store = await loaded(a())
    const request = hold(vi.mocked(finishToday))
    const finishing = store.finish('a')
    await flushPromises()
    const stale = hold(rpc)
    const refresh = store.load()
    // The load that follows the answer never arrives, so only the older one does.
    rpc.mockReturnValue(new Promise(() => undefined))
    request.resolve(answer(2))
    await finishing
    stale.resolve({ data: [a()], error: null })
    await refresh
    expect(shown(store)).toEqual(['a✓'])
  })

  it('takes the server row once a later load has it', async () => {
    const store = await loaded(a())
    serves(a({ title: 'From the server', done_at: NOW.toISOString() }))
    await store.finish('a')
    await flushPromises()
    serves(a({ title: 'Reopened elsewhere' }))
    await store.load()
    expect(store.items[0]).toMatchObject({ title: 'Reopened elsewhere', done_at: null })
  })

  it('puts the card back and says why when it fails, then reads the list again', async () => {
    const store = await loaded(a())
    vi.mocked(finishToday).mockRejectedValue(conflict)
    rpc.mockClear()
    await store.finish('a')
    expect(shown(store)).toEqual(['a'])
    expect(store.notice).toBeNull()
    expect(failed().map((failure) => failure.message)).toEqual([
      '“Order boxes” was not marked done. This card was changed somewhere else, so your change was not saved.',
    ])
    expect(rpc).toHaveBeenCalledWith('today_candidates', undefined, { get: true })
  })

  it('counts a write with no answer as made when the pin shows it', async () => {
    const store = await loaded(a())
    vi.mocked(finishToday).mockImplementation(() => {
      db.tables.today_items = [pinRow(DAY, 1, NOW.toISOString())]
      db.tables.cards = [cardRow({ version: 2, completed_at: NOW.toISOString() })]
      return Promise.reject(lost)
    })
    await store.finish('a')
    expect(failed()).toEqual([])
    expect(store.notice).toMatchObject({ canUndo: true })
  })

  it('reports a write with no answer that is not there either', async () => {
    const store = await loaded(a())
    vi.mocked(finishToday).mockRejectedValue(lost)
    await store.finish('a')
    expect(failed()[0]?.message).toContain('may not have been saved')
  })

  it.each([
    ['viewer', 'todo', false],
    ['approver', 'todo', false],
    ['approver', 'pending_approval', true],
    ['editor', 'pending_approval', false],
    ['editor', 'todo', true],
  ] as const)('offers a %s on a %s card: %s', async (role, column_category, isOffered) => {
    asRole(role)
    const store = await loaded(a({ column_category }))
    await store.finish('a')
    expect(vi.mocked(finishToday).mock.calls.length).toBe(isOffered ? 1 : 0)
  })

  it('does nothing to a done card', async () => {
    const store = await loaded(a({ done_at: NOW.toISOString() }))
    await store.finish('a')
    await store.postpone('a')
    expect(sent).toEqual([])
  })
})

describe('tomorrow', () => {
  it('takes the card off at once and offers Undo', async () => {
    const store = await loaded(a(), b)
    const request = hold(vi.mocked(moveToTomorrow))
    const moving = store.postpone('a')
    expect(shown(store)).toEqual(['b'])
    expect(store.notice).toMatchObject({ message: '“Order boxes” moved to tomorrow.' })
    await flushPromises()
    request.resolve(answer(1))
    await moving
    expect(moveToTomorrow).toHaveBeenCalledWith(DAY, 'a', 1)
  })

  it('counts a lost answer as made only when the pin has moved', async () => {
    const store = await loaded(a())
    db.tables.today_items = [pinRow(DAY, 1)]
    vi.mocked(moveToTomorrow).mockRejectedValueOnce(lost)
    await store.postpone('a')
    expect(failed()).toHaveLength(1)

    vi.mocked(moveToTomorrow).mockImplementation(() => {
      db.tables.today_items = [pinRow(NEXT, 1)]
      return Promise.reject(lost)
    })
    await store.postpone('a')
    expect(failed()).toHaveLength(1)
  })

  it('offers no Undo when what was there before could not be read', async () => {
    const store = await loaded(a())
    db.intercept = (request) =>
      request.table === 'today_items'
        ? Promise.resolve({ data: null, error: new Error('down'), count: null })
        : null
    await store.postpone('a')
    expect(moveToTomorrow).toHaveBeenCalled()
    expect(store.notice).toMatchObject({ canUndo: false })
  })
})

describe('several writes', () => {
  it('shows each at once and sends them one at a time, in order', async () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((card_id) => candidate({ card_id }))
    const store = await loaded(...rows)
    db.tables.cards = rows.map((row) => cardRow({ id: row.card_id }))
    const first = hold(vi.mocked(moveToTomorrow))

    const all = rows.map((row) => store.postpone(row.card_id))

    expect(shown(store)).toEqual([])
    await flushPromises()
    expect(moveToTomorrow).toHaveBeenCalledTimes(1)
    first.resolve(answer(1))
    await Promise.all(all)
    expect(sent.map((call) => call[2])).toEqual(['b', 'c', 'd', 'e'])
  })

  it('marks a slow one as saving', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const store = await loaded(a())
    vi.mocked(finishToday).mockReturnValue(new Promise(() => undefined))
    store.finish('a').catch(() => undefined)
    await vi.advanceTimersByTimeAsync(SLOW_SAVE_MS - 1)
    expect(store.savingIds.size).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect([...store.savingIds]).toEqual(['a'])
  })

  it('sends the version the API last returned, not the one still on the list', async () => {
    const store = await loaded(a())
    await store.finish('a')
    db.tables.cards = [cardRow({ version: 3 })]
    vi.mocked(updateCard).mockResolvedValue({ version: 9 } as never)
    store.undo()
    await flushPromises()
    await store.postpone('a')
    expect(moveToTomorrow).toHaveBeenCalledWith(DAY, 'a', 9)
  })
})

describe('a save from the card sheet still on its way', () => {
  it('goes first, and the write is sent on the version it made', async () => {
    const store = await loaded(a())
    const save = hold(vi.mocked(updateCard))
    useBoardStore()
      .updateCard('a', { title: 'New' }, 1)
      .catch(() => undefined)

    const finishing = store.finish('a')
    await flushPromises()
    expect(finishToday).not.toHaveBeenCalled()
    db.tables.cards = [cardRow({ version: 2 })]
    save.resolve({ id: 'a', project_id: 'p1', version: 2 } as never)
    await finishing

    expect(finishToday).toHaveBeenCalledWith(DAY, 'a', 2, 1000)
  })
})

describe("the user's own save, before the list has caught up", () => {
  /** A save from the sheet that is answered while the list still shows the old version. */
  async function saved() {
    const store = await loaded(a())
    vi.mocked(updateCard).mockResolvedValue({ id: 'a', project_id: 'p1', version: 2 } as never)
    await useBoardStore().updateCard('a', { title: 'New' }, 1)
    db.tables.cards = [cardRow({ version: 2 })]
    return store
  }

  it('is the version "done" is sent on', async () => {
    const store = await saved()
    await store.finish('a')
    expect(finishToday).toHaveBeenCalledWith(DAY, 'a', 2, 1000)
  })

  it('is the version "tomorrow" is sent on', async () => {
    const store = await saved()
    await store.postpone('a')
    expect(moveToTomorrow).toHaveBeenCalledWith(DAY, 'a', 2)
  })

  it('is not the version of somebody else’s change that was only read', async () => {
    const store = await loaded(a())
    db.tables.cards = [cardRow({ version: 3 })]
    await store.finish('a')
    expect(finishToday).toHaveBeenCalledWith(DAY, 'a', 1, 1000)
  })

  it('is not the version after a save that failed', async () => {
    const store = await loaded(a())
    const save = hold(vi.mocked(updateCard))
    const saving = useBoardStore().updateCard('a', { title: 'New' }, 1)
    const finishing = store.finish('a')
    db.tables.cards = [cardRow({ version: 3 })]
    save.reject(conflict)
    await Promise.all([saving, finishing])
    expect(finishToday).toHaveBeenCalledWith(DAY, 'a', 1, 1000)
  })
})

describe('a change of user', () => {
  it('sends nothing as the next person, and says nothing', async () => {
    const store = await loaded(a())
    let release: () => void = () => undefined
    db.intercept = (request) =>
      request.table === 'today_items'
        ? new Promise((resolve) => (release = () => resolve(db.answer(request))))
        : null
    const finishing = store.finish('a')
    await flushPromises()
    signIn('u2')
    release()
    await finishing
    expect(finishToday).not.toHaveBeenCalled()
    expect(failed()).toEqual([])
  })

  it('stops a half-made reorder', async () => {
    const store = await loaded(a(), b, c)
    const first = hold(vi.mocked(pinToday))
    const saving = store.arrange(['c', 'b', 'a'])
    await flushPromises()
    signIn('u2')
    first.resolve({ card_id: 'c', day: DAY, rank: 1, done_at: null })
    await saving
    expect(pinToday).toHaveBeenCalledTimes(1)
  })
})

describe('undo of done', () => {
  it('moves the card back where it was, on the answered version, and removes the new pin', async () => {
    const store = await loaded(b, a(), c)
    await store.finish('a')
    sent = []

    store.undo()
    expect(shown(store)).toEqual(['b', 'a', 'c'])
    expect(store.notice).toBeNull()
    await flushPromises()

    expect(sent).toEqual([
      ['patch', 'a', { column_id: 'col1', position: 7, version: 2 }],
      ['unpin', DAY, 'a'],
    ])
  })

  it('leaves a pin that was there, and puts back earlier ones removed with a new pin', async () => {
    db.tables.today_items = [pinRow(DAY, 5)]
    const store = await loaded(a())
    await store.finish('a')
    sent = []
    store.undo()
    await flushPromises()
    expect(sent.map((call) => call[0])).toEqual(['patch'])

    db.tables.today_items = [pinRow(EARLIER, 3), pinRow('2026-12-20', 4, NOW.toISOString())]
    await store.finish('a')
    sent = []
    store.undo()
    await flushPromises()
    expect(sent.slice(1)).toEqual([
      ['unpin', DAY, 'a'],
      ['pin', EARLIER, 'a', 3],
    ])
  })

  it('waits for the write it takes back', async () => {
    const store = await loaded(a())
    const request = hold(vi.mocked(finishToday))
    store.finish('a').catch(() => undefined)
    store.undo()
    await flushPromises()
    expect(updateCard).not.toHaveBeenCalled()
    request.resolve(answer(2))
    await flushPromises()
    expect(updateCard).toHaveBeenCalledWith('a', expect.objectContaining({ version: 2 }))
  })

  it('does nothing when the write it takes back failed', async () => {
    const store = await loaded(a())
    const request = hold(vi.mocked(finishToday))
    store.finish('a').catch(() => undefined)
    store.undo()
    await flushPromises()
    request.reject(conflict)
    await flushPromises()
    expect(sent).toEqual([])
    expect(shown(store)).toEqual(['a'])
  })

  it('says so, and touches nothing else, when the card was changed meanwhile', async () => {
    const store = await loaded(a())
    serves(a({ done_at: NOW.toISOString(), column_category: 'done' }))
    await store.finish('a')
    // The card as somebody else's change left it: not back where it was.
    db.tables.cards = [cardRow({ version: 3, completed_at: NOW.toISOString() })]
    vi.mocked(updateCard).mockRejectedValue(conflict)
    sent = []
    store.undo()
    await flushPromises()
    expect(sent).toEqual([])
    expect(shown(store)).toEqual(['a✓'])
    expect(failed()[0]?.message).toBe(
      '“Order boxes” was changed somewhere else, so it was not undone.',
    )
  })

  it('leaves the card where it was checked off when the undo is refused', async () => {
    const store = await loaded(b, a(), c)
    serves(a({ done_at: NOW.toISOString(), rank: 1 }), b, c)
    await store.finish('a')
    db.tables.cards = [cardRow({ version: 3, completed_at: NOW.toISOString() })]
    vi.mocked(updateCard).mockRejectedValue(conflict)
    store.undo()
    await flushPromises()
    expect(shown(store)).toEqual(['b', 'a✓', 'c'])
  })

  it.each([
    ['approver', false],
    ['owner', true],
  ])('is offered to an %s completing from Pending approval: %s', async (role, canUndo) => {
    asRole(role)
    const store = await loaded(a({ column_category: 'pending_approval' }))
    await store.finish('a')
    expect(store.notice).toMatchObject({ canUndo })
    store.undo()
    await flushPromises()
    expect(vi.mocked(updateCard).mock.calls.length).toBe(canUndo ? 1 : 0)
  })

  it.each([
    ['was already completed', cardRow({ completed_at: NOW.toISOString() }), 1],
    ['came back unchanged by us', cardRow(), 6],
  ])('is not offered for a card that %s', async (_, row, version) => {
    db.tables.cards = [row]
    vi.mocked(finishToday).mockResolvedValue(answer(version === 1 ? 2 : version))
    const store = await loaded(a())
    await store.finish('a')
    expect(store.notice).toMatchObject({ canUndo: false })
  })
})

describe('undo of tomorrow', () => {
  /** The server moves the due date along with the pin. */
  function movesDueDate(): void {
    vi.mocked(moveToTomorrow).mockResolvedValue(answer(2, { due_at: DUE_NEXT }))
  }

  it('restores the due date first, then removes the new pin and puts the old ones back', async () => {
    db.tables.cards = [cardRow({ due_at: DUE })]
    db.tables.today_items = [pinRow(EARLIER, 3), pinRow(DAY, 5)]
    movesDueDate()
    const store = await loaded(b, a({ due_at: DUE }))
    await store.postpone('a')
    sent = []

    store.undo()
    expect(shown(store)).toEqual(['b', 'a'])
    await flushPromises()

    // Removing a pin also removes earlier unfinished ones, so it has to come before them.
    expect(sent).toEqual([
      ['patch', 'a', { due_at: DUE, version: 2 }],
      ['unpin', NEXT, 'a'],
      ['pin', EARLIER, 'a', 3],
      ['pin', DAY, 'a', 5],
    ])
  })

  it('keeps a pin for tomorrow that was there already', async () => {
    db.tables.today_items = [pinRow(DAY, 5), pinRow(NEXT, 8)]
    const store = await loaded(a())
    await store.postpone('a')
    sent = []
    store.undo()
    await flushPromises()
    expect(sent).toEqual([['pin', DAY, 'a', 5]])
  })

  it.each([
    ['a due date that was later than today anyway', '2026-12-30T21:00:00+00:00', DUE_NEXT, 2],
    ['a date somebody else moved it to meanwhile', DUE, '2026-12-30T21:00:00+00:00', 2],
    ['two changes by others', DUE, DUE_NEXT, 3],
    ['a card the server did not edit', DUE, DUE, 1],
  ])('leaves the card alone after %s', async (_, before, after, version) => {
    db.tables.cards = [cardRow({ due_at: before })]
    vi.mocked(moveToTomorrow).mockResolvedValue(answer(version, { due_at: after }))
    const store = await loaded(a())
    await store.postpone('a')
    store.undo()
    await flushPromises()
    expect(updateCard).not.toHaveBeenCalled()
    expect(unpinToday).toHaveBeenCalledWith(NEXT, 'a')
  })

  it('touches no pin when the card was changed meanwhile', async () => {
    db.tables.cards = [cardRow({ due_at: DUE })]
    movesDueDate()
    const store = await loaded(a({ due_at: DUE }))
    await store.postpone('a')
    db.tables.cards = [cardRow({ version: 3, due_at: DUE_NEXT })]
    vi.mocked(updateCard).mockRejectedValue(conflict)
    sent = []
    store.undo()
    await flushPromises()
    expect(sent).toEqual([])
    expect(failed()[0]?.message).toContain('was changed somewhere else')
  })

  it('offers only the newest of two', async () => {
    const store = await loaded(a(), b)
    db.tables.cards = [cardRow(), cardRow({ id: 'b' })]
    await store.postpone('a')
    await store.postpone('b')
    expect(store.notice?.message).toContain('Bravo')
    sent = []
    store.undo()
    store.undo()
    await flushPromises()
    expect(sent).toEqual([['unpin', NEXT, 'b']])
  })
})

describe('pins and order', () => {
  it('takes an unpinned card off at once when only the pin listed it', async () => {
    const store = await loaded(a({ reasons: ['carried_over'] }), b)
    const request = hold(vi.mocked(unpinToday))
    const removing = store.unpin('a', CARD)
    expect(shown(store)).toEqual(['b'])
    await flushPromises()
    request.resolve()
    expect(await removing).toEqual({ status: 'saved' })
    expect(unpinToday).toHaveBeenCalledWith(DAY, 'a')
  })

  it('returns the reason a pin failed', async () => {
    const store = await loaded()
    vi.mocked(pinToday).mockRejectedValue(new ApiError(503, 'down'))
    expect(await store.pin('a', CARD)).toEqual({
      status: 'failed',
      message:
        '“Order boxes” was not pinned to Today. The server is having trouble. Nothing was saved.',
    })
  })

  it('shows a new order at once and saves only the ranks it needs', async () => {
    const store = await loaded(a({ rank: 1000 }), candidate({ card_id: 'b', rank: 2000 }), c)
    const saving = store.arrange(['a', 'c', 'b'])
    expect(shown(store)).toEqual(['a', 'c', 'b'])
    await saving
    expect(sent).toEqual([['pin', DAY, 'c', 1500]])
  })

  it('goes back and says so when the order cannot be saved', async () => {
    const store = await loaded(a(), b)
    vi.mocked(pinToday).mockRejectedValue(new ApiError(500, 'boom'))
    await store.arrange(['b', 'a'])
    expect(shown(store)).toEqual(['a', 'b'])
    expect(failed()[0]?.message).toContain('The new order of Today was not saved.')
  })
})

describe('what is left to say', () => {
  const down = new ApiError(503, 'down')
  const card = { kind: 'card', projectId: 'p1', cardId: 'a' }

  it('keeps a failed done and a failed tomorrow with the card to open', async () => {
    const store = await loaded(a(), b)
    vi.mocked(finishToday).mockRejectedValue(down)
    vi.mocked(moveToTomorrow).mockRejectedValue(down)
    await store.finish('a')
    await store.postpone('b')
    expect(failed()).toMatchObject([card, { ...card, cardId: 'b' }])
    expect(failed()[1]?.message).toContain('“Bravo” was not moved to tomorrow.')
  })

  it.each([
    ['pin', true, pinToday, 'was not pinned to Today'],
    ['unpin', false, unpinToday, 'was not unpinned from Today'],
  ] as const)(
    'keeps a failed %s so that it can be sent again',
    async (name, isPinned, mock, said) => {
      const store = await loaded()
      vi.mocked(mock).mockRejectedValue(down)
      await store[name]('a', CARD)
      expect(failed()).toMatchObject([{ kind: 'pin', projectId: 'p1', cardId: 'a', isPinned }])
      expect(failed()[0]?.message).toContain(said)
    },
  )

  it('leaves a pin failure to a caller that is there to say it', async () => {
    const store = await loaded()
    vi.mocked(pinToday).mockRejectedValue(down)
    expect(await store.pin('a', CARD, () => true)).toMatchObject({ status: 'failed' })
    expect(failed()).toEqual([])
  })

  it('drops a pin failure once a later pin or unpin of the card is saved', async () => {
    const store = await loaded()
    vi.mocked(unpinToday).mockRejectedValueOnce(down)
    await store.unpin('a', CARD)
    await store.pin('b', CARD)
    expect(failed()).toHaveLength(1)
    await store.pin('a', CARD)
    expect(failed()).toEqual([])
  })

  it('keeps a failed reorder until a later one is saved', async () => {
    const store = await loaded(a(), b)
    vi.mocked(pinToday).mockRejectedValueOnce(down)
    await store.arrange(['b', 'a'])
    expect(failed()).toMatchObject([{ kind: 'order' }])
    await store.arrange(['b', 'a'])
    expect(failed()).toEqual([])
  })

  it('says an Undo did not happen when what was there before could not be read', async () => {
    const store = await loaded(a())
    db.intercept = () => Promise.resolve({ data: null, error: new Error('down'), count: null })
    const request = hold(vi.mocked(finishToday))
    const finishing = store.finish('a')
    await flushPromises()
    store.undo()
    request.resolve(answer(2))
    await finishing
    await flushPromises()
    expect(failed()).toMatchObject([card])
    expect(failed()[0]?.message).toBe(
      'Could not undo marking “Order boxes” done. Open the card to check it.',
    )
  })

  it('says only that the action failed when its Undo was already waiting', async () => {
    const store = await loaded(a())
    const request = hold(vi.mocked(finishToday))
    const finishing = store.finish('a')
    await flushPromises()
    store.undo()
    request.reject(down)
    await finishing
    await flushPromises()
    expect(failed()).toHaveLength(1)
    expect(failed()[0]?.message).toContain('was not marked done')
  })

  it('names the action whose Undo failed', async () => {
    const store = await loaded(a())
    await store.postpone('a')
    vi.mocked(unpinToday).mockRejectedValue(down)
    store.undo()
    await flushPromises()
    expect(failed()).toMatchObject([card])
    expect(failed()[0]?.message).toContain('Could not undo moving “Order boxes” to tomorrow.')
  })

  it('is writing until the last Today write is answered', async () => {
    const store = await loaded()
    expect(store.isWriting).toBe(false)
    const request = hold(vi.mocked(unpinToday))
    const removing = store.unpin('a', CARD)
    expect(store.isWriting).toBe(true)
    await flushPromises()
    request.resolve()
    await removing
    expect(store.isWriting).toBe(false)
  })
})

describe('a carried card', () => {
  it('is not taken as unpinned while its earlier pin is still there', async () => {
    db.tables.today_items = [pinRow(EARLIER, 3)]
    const store = await loaded(a({ reasons: ['carried_over'] }))
    vi.mocked(unpinToday).mockRejectedValue(lost)
    expect(await store.unpin('a', CARD)).toMatchObject({ status: 'failed' })
    expect(failed()).toMatchObject([{ kind: 'pin', isPinned: false }])
    expect(shown(store)).toEqual(['a'])
  })

  it('counts as unpinned once no unfinished pin is left', async () => {
    db.tables.today_items = [pinRow(EARLIER, 3, NOW.toISOString())]
    const store = await loaded(a({ reasons: ['carried_over'] }))
    vi.mocked(unpinToday).mockRejectedValue(lost)
    expect(await store.unpin('a', CARD)).toEqual({ status: 'saved' })
  })
})

describe('ranks planned ahead of the answers', () => {
  const down = new ApiError(503, 'down')
  const x = candidate({ card_id: 'x', rank: 1000 })
  const y = candidate({ card_id: 'y', rank: 2000 })
  const ranks = () => sent.filter((call) => call[0] === 'pin').map((call) => [call[2], call[3]])

  it('gives a done card the next rank, and plans a reorder past it', async () => {
    const store = await loaded(x, y, a(), b)
    const request = hold(vi.mocked(finishToday))
    const finishing = store.finish('a')
    expect(store.items.find((row) => row.card_id === 'a')?.rank).toBe(3000)
    const saving = store.arrange(['x', 'y', 'b', 'a'])
    await flushPromises()
    request.resolve(answer(2))
    await Promise.all([finishing, saving])
    expect(finishToday).toHaveBeenCalledWith(DAY, 'a', 1, 3000)
    // Between y and the rank "done" was sent, though that answer was still out.
    expect(ranks()).toEqual([['b', 2500]])
  })

  it('leaves a rank a done card already has', async () => {
    const store = await loaded(x, y)
    await store.finish('x')
    expect(finishToday).toHaveBeenCalledWith(DAY, 'x', 1, null)
  })

  it('plans a waiting reorder again when the one before it failed', async () => {
    const store = await loaded(x, y, a({ rank: 3000 }))
    vi.mocked(pinToday).mockRejectedValueOnce(down)
    const first = store.arrange(['y', 'x', 'a'])
    const second = store.arrange(['y', 'a', 'x'])
    await Promise.all([first, second])
    // Planned on the server's x, y, a: only x has to move for y, a, x.
    expect(ranks()).toEqual([['x', 4000]])
    expect(failed()).toMatchObject([{ kind: 'order' }])
  })

  it('plans a waiting "done" again from the server after a failure', async () => {
    const store = await loaded(x, y, a())
    vi.mocked(pinToday).mockRejectedValueOnce(down)
    const first = store.arrange(['y', 'x', 'a'])
    // Planned past a new rank that is never saved.
    const finishing = store.finish('a')
    expect(store.items.find((row) => row.card_id === 'a')?.rank).toBe(4000)
    await Promise.all([first, finishing])
    expect(finishToday).toHaveBeenCalledWith(DAY, 'a', 1, 3000)
  })

  it('still sends "done" when the list to plan it from cannot be read', async () => {
    const store = await loaded(x, y, a())
    vi.mocked(pinToday).mockRejectedValueOnce(down)
    const first = store.arrange(['y', 'x', 'a'])
    rpc.mockResolvedValue({ data: null, error: { message: 'down' } })
    const finishing = store.finish('a')
    await Promise.all([first, finishing])
    // Without a rank, the server picks one.
    expect(finishToday).toHaveBeenCalledWith(DAY, 'a', 1, null)
  })

  it('reads the list before a reorder that follows a pin, whose rank the server picked', async () => {
    const store = await loaded(x, a())
    serves(x, a({ rank: 2000 }))
    const pinning = store.pin('a', CARD)
    const saving = store.arrange(['a', 'x'])
    await Promise.all([pinning, saving])
    expect(ranks()).toEqual([
      ['a', undefined],
      ['x', 3000],
    ])
  })

  it('says so when a reorder that has to be planned again cannot read the list', async () => {
    const store = await loaded(x, y)
    vi.mocked(pinToday).mockRejectedValueOnce(down)
    const first = store.arrange(['y', 'x'])
    rpc.mockResolvedValue({ data: null, error: { message: 'down' } })
    const second = store.arrange(['x', 'y'])
    await Promise.all([first, second])
    expect(pinToday).toHaveBeenCalledTimes(1)
  })
})

describe('an earlier reorder that failed', () => {
  it('stays said when one already waiting is saved', async () => {
    const store = await loaded(a(), b)
    vi.mocked(pinToday).mockRejectedValueOnce(new ApiError(503, 'down'))
    const first = store.arrange(['b', 'a'])
    const second = store.arrange(['b', 'a'])
    await Promise.all([first, second])
    expect(failed()).toMatchObject([{ kind: 'order' }])
  })
})

describe('a server that stops answering', () => {
  const rows = ['a', 'b', 'c', 'd'].map((card_id) => candidate({ card_id }))

  async function fourSwipes() {
    const store = await loaded(...rows)
    db.tables.cards = rows.map((row) => cardRow({ id: row.card_id }))
    const first = hold(vi.mocked(moveToTomorrow))
    const all = rows.map((row) => store.postpone(row.card_id))
    await flushPromises()
    return { store, first, all }
  }

  it('fails what was waiting together, without sending it, after one look', async () => {
    vi.mocked(getHealth).mockResolvedValue('offline')
    const { first, all, store } = await fourSwipes()
    first.reject(lost)
    await Promise.all(all)
    expect(moveToTomorrow).toHaveBeenCalledTimes(1)
    expect(getHealth).toHaveBeenCalledTimes(1)
    expect(shown(store)).toEqual(['a', 'b', 'c', 'd'])
    expect(
      failed()
        .slice(1)
        .map((failure) => failure.message),
    ).toEqual(
      ['Order boxes', 'Order boxes', 'Order boxes'].map(
        (title) =>
          `“${title}” was not moved to tomorrow. The server is not answering, so this was not sent.`,
      ),
    )
  })

  it('sends what was waiting to a server that still answers, however slowly', async () => {
    const { first, all } = await fourSwipes()
    first.reject(lost)
    await Promise.all(all)
    expect(moveToTomorrow).toHaveBeenCalledTimes(4)
    expect(failed()).toHaveLength(1)
  })

  it('sends what is done after the failure as usual', async () => {
    vi.mocked(getHealth).mockResolvedValue('offline')
    const { store, first, all } = await fourSwipes()
    first.reject(lost)
    await Promise.all(all)
    await store.postpone('a')
    expect(moveToTomorrow).toHaveBeenCalledTimes(2)
  })

  it('says nothing about an Undo of something that was never sent', async () => {
    vi.mocked(getHealth).mockResolvedValue('offline')
    const { store, first, all } = await fourSwipes()
    store.undo()
    first.reject(lost)
    await Promise.all(all)
    await flushPromises()
    expect(failed()).toHaveLength(4)
  })
})

describe('an Undo whose first try landed', () => {
  const back = cardRow({ version: 3, due_at: DUE })

  async function undone(card: Record<string, unknown>, error: ApiError) {
    db.tables.cards = [cardRow({ due_at: DUE })]
    db.tables.today_items = [pinRow(DAY, 5)]
    vi.mocked(moveToTomorrow).mockResolvedValue(answer(2, { due_at: DUE_NEXT }))
    const store = await loaded(a({ due_at: DUE }))
    await store.postpone('a')
    vi.mocked(updateCard).mockImplementation(() => {
      db.tables.cards = [card]
      return Promise.reject(error)
    })
    sent = []
    store.undo()
    await flushPromises()
    return store
  }

  it.each([
    ['refused', conflict],
    ['unanswered', lost],
  ])('goes on to the pins when the second try is %s', async (_, error) => {
    await undone(back, error)
    expect(sent.map((call) => call[0])).toEqual(['unpin', 'pin'])
    expect(failed()).toEqual([])
  })

  it('is refused when the card does not read as wanted', async () => {
    await undone(cardRow({ version: 3, due_at: '2026-12-30T21:00:00+00:00' }), conflict)
    expect(sent).toEqual([])
    expect(failed()[0]?.message).toContain('was changed somewhere else')
  })

  it('does not take on a version with somebody else’s later change in it', async () => {
    const store = await undone(cardRow({ version: 7, due_at: DUE }), conflict)
    vi.mocked(moveToTomorrow).mockClear()
    await store.postpone('a')
    expect(moveToTomorrow).toHaveBeenCalledWith(DAY, 'a', 3)
  })

  it('takes a done card as moved back only when it is in its old column', async () => {
    const store = await loaded(a())
    await store.finish('a')
    db.tables.cards = [cardRow({ column_id: 'elsewhere', version: 3 })]
    vi.mocked(updateCard).mockRejectedValue(conflict)
    sent = []
    store.undo()
    await flushPromises()
    expect(sent).toEqual([])
    expect(failed()).toHaveLength(1)
  })
})

describe('a moved card whose order has to be planned again', () => {
  const x = candidate({ card_id: 'x', rank: 1000 })
  const y = candidate({ card_id: 'y', rank: 2000 })
  const z = candidate({ card_id: 'z', rank: 3000 })
  const ranks = () => sent.filter((call) => call[0] === 'pin').map((call) => [call[2], call[3]])
  // y moved to the top, shown as y x z.
  const move = { cardId: 'y', slot: { above: null, below: 'x' } }

  it('is placed alone in the server list, keeping what changed there', async () => {
    const store = await loaded(x, y, z)
    vi.mocked(pinToday).mockRejectedValueOnce(new ApiError(503, 'down'))
    const first = store.arrange(['x', 'z', 'y'])
    // Another device has put z first by the time this is planned again.
    serves({ ...z, rank: 500 }, x, y)
    const second = store.arrange(['y', 'x', 'z'], move)
    await Promise.all([first, second])
    // z stays first and y goes right before x: z, y, x, which takes one write, to x.
    expect(ranks()).toEqual([['x', 3000]])
  })

  it('says so when that card has left the server list', async () => {
    const store = await loaded(x, y, z)
    // A pin's rank is not known yet, so the order is planned from the server's list.
    serves(x, z)
    const pinning = store.pin('z', CARD)
    const saving = store.arrange(['y', 'x', 'z'], move)
    await Promise.all([pinning, saving])
    expect(pinToday).toHaveBeenCalledTimes(1)
    expect(failed()).toMatchObject([{ kind: 'order' }])
  })
})
