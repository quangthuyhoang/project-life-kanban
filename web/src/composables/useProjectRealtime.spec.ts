// Tests for useProjectRealtime: which events are applied, which read the board again, and how often.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope, type Ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { Session } from '@supabase/supabase-js'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
const rt = await vi.hoisted(async () =>
  (await import('@/lib/realtime.fixtures')).createFakeRealtime(),
)
vi.mock('@/lib/supabase', () => ({
  supabase: { ...rt, from: (table: string) => db.from(table) },
}))
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  updateCard: vi.fn(),
}))

import { updateCard } from '@/api/client'
import { APPLY_MS, useProjectRealtime } from '@/composables/useProjectRealtime'
import { MIN_GAP_MS } from '@/lib/coalesce'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import { useCommentsStore } from '@/stores/comments'
import {
  CARD_ID,
  makeColumn,
  makeFullCard,
  makeProject,
  OTHER_PROJECT_ID,
  PROJECT_ID,
} from '@/stores/board.fixtures'
import type { FakeChannel } from '@/lib/realtime.fixtures'

const pass = (ms = MIN_GAP_MS * 2) => vi.advanceTimersByTimeAsync(ms)

let scope: EffectScope
let projectId: Ref<string | null>
let reload = vi.fn()
let channel: FakeChannel

const card = (overrides = {}) => ({ ...makeFullCard(), ...overrides })
const titleOf = (id: string = CARD_ID) => useBoardStore().findCard(id)?.title
const filtered = { project_id: PROJECT_ID }

beforeEach(async () => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  setActivePinia(createPinia())
  rt.reset()
  db.reset()
  db.tables.projects = [{ ...makeProject() }]
  db.tables.board_columns = [makeColumn()]
  db.tables.cards = [card()]
  useAuthStore().session = { access_token: 't', user: { id: 'u1' } } as Session
  await useBoardStore().load(PROJECT_ID)
  projectId = ref(PROJECT_ID)
  reload = vi.fn(async () => true)
  scope = effectScope()
  scope.run(() => useProjectRealtime(() => projectId.value, reload))
  await pass(0)
  channel = rt.only()
})
afterEach(() => {
  scope.stop()
  vi.useRealTimers()
})

describe('card events', () => {
  it('applies a complete, newer card without reading the board', async () => {
    channel.emit('cards', 'UPDATE', card({ title: 'Theirs', version: 2 }))
    await pass()
    expect(titleOf()).toBe('Theirs')
    expect(reload).not.toHaveBeenCalled()
  })

  it('adds a card someone else made', async () => {
    const id = '44444444-4444-4444-8444-444444444444'
    channel.emit('cards', 'INSERT', card({ id, title: 'New' }))
    await pass()
    expect(titleOf(id)).toBe('New')
    expect(reload).not.toHaveBeenCalled()
  })

  it('ignores one that is older than, or as old as, what is shown', async () => {
    channel.emit('cards', 'UPDATE', card({ title: 'Three', version: 3 }))
    await pass()
    const before = useBoardStore().state
    channel.emit('cards', 'UPDATE', card({ title: 'Two', version: 2 }))
    channel.emit('cards', 'UPDATE', card({ title: 'Also three', version: 3 }))
    await pass()
    expect(titleOf()).toBe('Three')
    expect(useBoardStore().state).toBe(before)
    expect(reload).not.toHaveBeenCalled()
  })

  it('redraws a renumbered column once, not once per card', async () => {
    const board = useBoardStore()
    for (let version = 2; version <= 20; version++) {
      channel.emit('cards', 'UPDATE', card({ position: version, version }))
    }
    expect(board.findCard(CARD_ID)?.version).toBe(1)
    await pass(APPLY_MS)
    expect(board.findCard(CARD_ID)?.version).toBe(20)
  })

  it.each([
    ['a row with a column missing', { id: CARD_ID, project_id: PROJECT_ID }, null],
    ['an event with an error', card({ title: 'Cut', version: 9 }), ['Error 413']],
  ])('reads the board for %s', async (_, row, errors) => {
    channel.emit('cards', 'UPDATE', row, {}, errors)
    await pass()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(titleOf()).toBe('Fix the gate')
  })

  it('reads the board for a card in a column it does not know', async () => {
    channel.emit('cards', 'UPDATE', card({ column_id: 'new-column', version: 2 }))
    await pass()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('ignores a card of another project', async () => {
    channel.bindings
      .find((b) => b.filter.table === 'cards' && b.filter.event === '*')
      ?.callback({
        eventType: 'INSERT',
        new: card({ id: 'x', project_id: OTHER_PROJECT_ID, column_id: 'their-column' }),
        errors: null,
      })
    await pass()
    expect(titleOf('x')).toBeUndefined()
    expect(reload).not.toHaveBeenCalled()
  })

  it('keeps our own change on screen, whichever of answer and events comes first', async () => {
    let answer: (saved: ReturnType<typeof card>) => void = () => undefined
    vi.mocked(updateCard).mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const saving = useBoardStore().updateCard(CARD_ID, { title: 'Mine' })
    // An event from before our write, then ours, then the answer.
    channel.emit('cards', 'UPDATE', card({ priority: 2, version: 2 }))
    await pass()
    expect(titleOf()).toBe('Mine')
    channel.emit('cards', 'UPDATE', card({ title: 'Mine', version: 3 }))
    await pass()
    answer(card({ title: 'Mine', version: 3 }))
    await saving
    channel.emit('cards', 'UPDATE', card({ priority: 2, version: 2 }))
    await pass()
    expect(titleOf()).toBe('Mine')
  })

  it('reads the board when a card on it is deleted, and not for any other', async () => {
    channel.emit('cards', 'DELETE', {}, { id: 'someone-elses' })
    await pass()
    expect(reload).not.toHaveBeenCalled()
    channel.emit('cards', 'DELETE', {}, { id: CARD_ID })
    await pass()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('drops gathered events with the channel', async () => {
    channel.emit('cards', 'UPDATE', card({ title: 'Late', version: 2 }))
    scope.stop()
    await pass()
    expect(titleOf()).toBe('Fix the gate')
  })
})

describe('other events', () => {
  it.each([
    ['board_columns', 'INSERT', { ...filtered, id: 'c' }, {}],
    ['board_columns', 'UPDATE', { ...filtered, id: 'todo' }, {}],
    ['board_columns', 'DELETE', {}, { id: 'todo' }],
    ['projects', 'UPDATE', { id: PROJECT_ID }, {}],
    ['project_members', 'INSERT', filtered, {}],
    ['project_members', 'UPDATE', filtered, {}],
    ['project_members', 'DELETE', {}, { project_id: PROJECT_ID, user_id: 'u1' }],
  ] as const)('reads the board on %s %s', async (table, type, row, old) => {
    channel.emit(table, type, row, old)
    await pass()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('ignores a column deleted on another board', async () => {
    channel.emit('board_columns', 'DELETE', {}, { id: 'elsewhere' })
    await pass()
    expect(reload).not.toHaveBeenCalled()
  })

  it('reads once for a burst', async () => {
    for (let i = 0; i < 50; i++) channel.emit('board_columns', 'UPDATE', filtered)
    await pass(MIN_GAP_MS * 4)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reads the board and the shown comments once the channel is live', async () => {
    const comments = useCommentsStore()
    comments.hold(CARD_ID)
    channel.join()
    await pass()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(db.requests.filter((r) => r.table === 'comments')).toHaveLength(1)
  })

  it('reads comments only for a card whose comments are shown', async () => {
    const reads = () => db.requests.filter((r) => r.table === 'comments').length
    const release = useCommentsStore().hold(CARD_ID)
    channel.emit('comments', 'INSERT', { ...filtered, card_id: 'another' })
    await pass()
    expect(reads()).toBe(0)
    channel.emit('comments', 'INSERT', { ...filtered, card_id: CARD_ID })
    await pass()
    expect(reads()).toBe(1)
    release()
    channel.emit('comments', 'UPDATE', { ...filtered, card_id: CARD_ID })
    await pass()
    expect(reads()).toBe(1)
  })
})
