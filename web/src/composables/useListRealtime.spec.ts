// Tests for useTodayRealtime and useProjectsRealtime: which events read the lists again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { Session } from '@supabase/supabase-js'

const rt = await vi.hoisted(async () =>
  (await import('@/lib/realtime.fixtures')).createFakeRealtime(),
)
const rpc = vi.hoisted(() => vi.fn())
const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
vi.mock('@/lib/supabase', () => ({
  supabase: { ...rt, rpc, from: (table: string) => db.from(table) },
}))

import { useProjectsRealtime } from '@/composables/useProjectsRealtime'
import { useTodayRealtime } from '@/composables/useTodayRealtime'
import { MIN_GAP_MS } from '@/lib/coalesce'
import { useAuthStore } from '@/stores/auth'
import { makeProject, PROJECT_ID } from '@/stores/board.fixtures'
import { useProjectsStore } from '@/stores/projects'
import { candidate } from '@/stores/today.fixtures'
import { useTodayStore } from '@/stores/today'

const pass = (ms = MIN_GAP_MS * 2) => vi.advanceTimersByTimeAsync(ms)
let scope: EffectScope
let reload = vi.fn()

type Event = readonly [string, 'INSERT' | 'UPDATE' | 'DELETE', object, object]
const mine = { user_id: 'u1' }

async function start(use: (reload: () => Promise<unknown>) => void): Promise<void> {
  scope = effectScope()
  scope.run(() => use(reload))
  await pass(0)
}

beforeEach(async () => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  rt.reset()
  db.reset()
  reload = vi.fn(async () => true)
  useAuthStore().session = { access_token: 't', user: { id: 'u1' } } as Session
  rpc.mockResolvedValue({ data: [candidate({})], error: null })
  db.tables.projects = [{ ...makeProject(), kind: 'personal', project_members: [] }]
  await useTodayStore().load()
  await useProjectsStore().load()
})
afterEach(() => {
  scope.stop()
  vi.useRealTimers()
})

describe('useTodayRealtime', () => {
  it.each<Event>([
    ['cards', 'INSERT', { id: 'new' }, {}],
    ['cards', 'UPDATE', { id: 'c1' }, {}],
    ['cards', 'DELETE', {}, { id: 'c1' }],
    ['board_columns', 'UPDATE', {}, {}],
    ['projects', 'UPDATE', {}, {}],
    ['project_members', 'INSERT', mine, {}],
    ['project_members', 'DELETE', {}, mine],
    ['today_items', 'INSERT', mine, {}],
    ['today_items', 'UPDATE', mine, {}],
    ['today_items', 'DELETE', {}, {}],
  ])('reads Today on %s %s', async (table, type, row, old) => {
    await start(useTodayRealtime)
    rt.only().emit(table, type, row, old)
    await pass()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('ignores the deletion of a card that is not on the list', async () => {
    await start(useTodayRealtime)
    rt.only().emit('cards', 'DELETE', {}, { id: 'someone-elses' })
    await pass()
    expect(reload).not.toHaveBeenCalled()
  })

  it('reads once when live', async () => {
    await start(useTodayRealtime)
    rt.only().join()
    await pass()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reads once for a burst', async () => {
    await start(useTodayRealtime)
    for (let i = 0; i < 30; i++) rt.only().emit('cards', 'UPDATE', { id: 'c1' })
    await pass(MIN_GAP_MS * 4)
    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('useProjectsRealtime', () => {
  it.each<Event>([
    ['projects', 'INSERT', {}, {}],
    ['projects', 'UPDATE', {}, {}],
    ['projects', 'DELETE', {}, { id: PROJECT_ID }],
    ['project_members', 'INSERT', mine, {}],
    ['project_members', 'UPDATE', mine, {}],
    ['project_members', 'DELETE', {}, mine],
  ])('reads the list on %s %s', async (table, type, row, old) => {
    await start(useProjectsRealtime)
    rt.only().emit(table, type, row, old)
    await pass()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reads the list once live, and ignores what is not about it', async () => {
    await start(useProjectsRealtime)
    rt.only().emit('projects', 'DELETE', {}, { id: 'someone-elses' })
    rt.only().emit('project_members', 'INSERT', { user_id: 'u2' })
    await pass()
    expect(reload).not.toHaveBeenCalled()
    rt.only().join()
    await pass()
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
