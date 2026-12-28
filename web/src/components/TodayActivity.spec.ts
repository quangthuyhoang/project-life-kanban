// Tests for Today's line about the latest thing that happened.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
// Today's own read goes through `rpc`, which the fake lacks.
vi.mock('@/lib/supabase', () => ({
  supabase: Object.assign(db, { rpc: () => Promise.resolve({ data: [], error: null }) }),
}))

import TodayActivity from '@/components/TodayActivity.vue'
import { useAuthStore } from '@/stores/auth'
import { useTodayStore } from '@/stores/today'
import { CARD_ID, makeColumn, makeMember, PROJECT_ID } from '@/stores/board.fixtures'

const event = (id: number, title: string) => ({
  id,
  project_id: PROJECT_ID,
  card_id: CARD_ID,
  actor_id: 'u1',
  origin: 'user',
  kind: 'completed',
  diff: {},
  created_at: '2026-12-01T10:00:00+00:00',
  profiles: { display_name: 'Ann' },
  cards: { title },
})

const show = () => mount(TodayActivity, { global: { stubs: { RouterLink: RouterLinkStub } } })

beforeEach(() => {
  setActivePinia(createPinia())
  db.reset()
  db.tables.board_columns = [makeColumn()]
  db.tables.project_members = [makeMember('u1', 'Ann')]
  db.tables.card_events = [event(1, 'Older'), event(2, 'Gate')]
  Object.assign(useAuthStore(), { session: { user: { id: 'u1' } } })
})

describe('TodayActivity', () => {
  it('shows the newest event and links to its card', async () => {
    const view = show()
    await flushPromises()
    expect(view.text()).toContain('Ann completed “Gate”')
    expect(view.findComponent(RouterLinkStub).props('to')).toEqual({ query: { card: CARD_ID } })
    const read = db.requests.find((request) => request.table === 'card_events')
    expect(read?.other).toContain('kind.neq.moved,diff->column_id.not.is.null')
    expect(read?.other).toContain('card_id not is null')
    expect(read?.limit).toBe(1)
  })

  it('is absent when it can’t load, and when nothing has happened', async () => {
    db.intercept = (request) =>
      request.table === 'card_events'
        ? Promise.resolve({ data: null, error: new Error('down'), count: null })
        : null
    const failed = show()
    await flushPromises()
    expect(failed.text()).toBe('')

    setActivePinia(createPinia())
    db.intercept = null
    db.tables.card_events = []
    const empty = show()
    await flushPromises()
    expect(empty.text()).toBe('')
  })

  it('reads again when Today is loaded again, keeping the line if that fails', async () => {
    const view = show()
    await flushPromises()
    db.tables.card_events = [event(3, 'Newest')]
    await useTodayStore().load()
    await flushPromises()
    expect(view.text()).toContain('Newest')

    db.intercept = (request) =>
      request.table === 'card_events'
        ? Promise.resolve({ data: null, error: new Error('down'), count: null })
        : null
    await useTodayStore().load()
    await flushPromises()
    expect(view.text()).toContain('Newest')
  })
})
