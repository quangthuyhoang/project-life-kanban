// Tests for changing users on one tab: the real App, router, stores and API client, with Supabase
// and fetch faked. Nothing of the previous user may show, or come back with a late response.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { defineStore, getActivePinia } from 'pinia'
import type { FakeResponse } from '@/stores/board.fixtures'

type UserName = 'alice' | 'bob'
type Listener = (event: string, session: unknown) => void

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  refreshSession: vi.fn(),
  signOut: vi.fn(),
}))
const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ supabase: { auth, rpc, from: db.from } }))
vi.mock('virtual:pwa-register/vue', async () => {
  const { ref } = await import('vue')
  return {
    useRegisterSW: () => ({
      needRefresh: ref(false),
      offlineReady: ref(false),
      updateServiceWorker: vi.fn(),
    }),
  }
})

import App from '@/App.vue'
import { router } from '@/router'
import { createAppPinia } from '@/stores/appPinia'
import { makeCard, makeColumn, makeProject, PROJECT_ID } from '@/stores/board.fixtures'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import { useMeStore } from '@/stores/me'
import { useProjectsStore } from '@/stores/projects'
import { useServerStatusStore } from '@/stores/serverStatus'
import { useTodayStore } from '@/stores/today'

const BOARD_PATH = `/projects/${PROJECT_ID}`
const SCREENS = [
  ['/today', 'errand'],
  ['/projects', 'house'],
  [BOARD_PATH, 'chore'],
  ['/settings', '@example.test'],
] as const

let listener: Listener = () => undefined
let current: UserName | null = null
let wrapper: VueWrapper | null = null
/** Requests answered with a promise the test settles later. */
let isHolding = false
let isFailing = false
let isRejectingTokens = false
const held: (() => void)[] = []

const sessionOf = (user: UserName): object => ({
  access_token: user,
  user: { id: user, email: `${user}@example.test` },
})

/** Answers now, or keeps the answer for `releaseHeld` if the test asked for that. */
function answer<T>(value: T): Promise<T> {
  if (!isHolding) return Promise.resolve(value)
  return new Promise((resolve) => held.push(() => resolve(value)))
}

async function releaseHeld(): Promise<void> {
  held.splice(0).forEach((release) => release())
  await flushPromises()
}

/** Each user's rows, as RLS would show them. */
function showRowsOf(user: UserName): void {
  db.tables.projects = [{ ...makeProject({ name: `${user} house` }), project_members: [] }]
  db.tables.board_columns = [makeColumn()]
  db.tables.cards = [makeCard({ title: `${user} chore` })]
}

/** What supabase-js does when this or another tab signs in, refreshes or signs out. */
function emit(event: string, user: UserName | null): void {
  current = user
  if (user) showRowsOf(user)
  listener(event, user ? sessionOf(user) : null)
}

function todayRows(user: UserName): object[] {
  return [
    {
      card_id: `${user}-card`,
      project_id: PROJECT_ID,
      reasons: ['due'],
      version: 1,
      title: `${user} errand`,
      project_name: 'Errands',
      column_category: 'todo',
      due_at: null,
      start_at: null,
      done_at: null,
      critical: false,
      priority: 0,
      source: 'manual',
    },
  ]
}

/** How often the list itself was asked for; progress is asked for alongside it. */
const listLoads = (): number =>
  rpc.mock.calls.filter(([name]) => name === 'today_candidates').length

function fakeFetch(url: string, init: RequestInit): Promise<Response> {
  if (url.endsWith('/health')) return Promise.resolve(new Response('{}'))
  const token = new Headers(init.headers).get('Authorization')?.replace('Bearer ', '')
  if (isRejectingTokens) return answer(new Response('{}', { status: 401 }))
  if (isFailing) return answer(new Response('{}', { status: 500 }))
  return answer(
    new Response(
      JSON.stringify({
        id: token,
        email: `${token}@example.test`,
        display_name: `${token} name`,
        avatar_url: `https://example.test/${token}.png`,
        timezone: 'UTC',
      }),
    ),
  )
}

const shown = (): string => wrapper?.html().toLowerCase() ?? ''

async function open(path: string, expected: string): Promise<VueWrapper> {
  const pinia = createAppPinia()
  await router.push('/sign-in').catch(() => undefined)
  wrapper = mount(App, { attachTo: document.body, global: { plugins: [pinia, router] } })
  await useAuthStore().init()
  await router.push(path)
  // Views are lazy-loaded, so wait for the data rather than for one tick.
  await vi.waitFor(() => expect(shown()).toContain(expected))
  await flushPromises()
  return wrapper
}

function button(name: string): ReturnType<VueWrapper['findAll']>[number] {
  const found = wrapper?.findAll('button').find((b) => b.text() === name)
  if (!found) throw new Error(`no button ${name}`)
  return found
}

beforeEach(async () => {
  vi.clearAllMocks()
  db.reset()
  held.length = 0
  isHolding = isFailing = isRejectingTokens = false
  current = 'alice'
  showRowsOf('alice')
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  auth.getSession.mockImplementation(() =>
    Promise.resolve({ data: { session: current && sessionOf(current) }, error: null }),
  )
  auth.onAuthStateChange.mockImplementation((next: Listener) => (listener = next))
  // Like supabase-js, the event fires first and the call returns later (storage, revocation), so
  // the app has time to react to the event before the caller carries on.
  auth.signOut.mockImplementation(async () => {
    emit('SIGNED_OUT', null)
    await new Promise((resolve) => setTimeout(resolve, 20))
    return { error: null }
  })
  // As supabase-js does: a rejected refresh removes the session before returning.
  auth.refreshSession.mockImplementation(() => {
    emit('SIGNED_OUT', null)
    return Promise.resolve({ data: { session: null }, error: { message: 'revoked' } })
  })
  rpc.mockImplementation((name: string) => {
    if (isFailing) return answer({ data: null, error: { message: 'boom' } })
    const rows = current && name === 'today_candidates' ? todayRows(current) : []
    return answer({ data: rows, error: null })
  })
  db.intercept = (request) => {
    if (isFailing) return answer<FakeResponse>({ data: null, error: new Error(), count: null })
    return isHolding ? answer(db.answer(request)) : null
  }
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
})

describe('when the session ends', () => {
  it.each(SCREENS)('leaves %s after a sign-out in another tab', async (path, expected) => {
    await open(path, expected)
    rpc.mockClear()
    db.requests.length = 0
    vi.mocked(fetch).mockClear()
    emit('SIGNED_OUT', null)
    await nextTick()
    expect(shown()).not.toContain('alice')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('sign-in')
    expect(router.currentRoute.value.query.redirect).toBe(path)
    expect(shown()).not.toContain('alice')
    // The screen being left must not start again with nobody signed in.
    expect([rpc.mock.calls.length, db.requests.length]).toEqual([0, 0])
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/api/'))).toEqual([])
  })

  it('goes to a plain sign-in after Sign out in the menu', async () => {
    await open('/today', 'alice errand')
    await wrapper?.get('button[aria-haspopup="menu"]').trigger('click')
    await button('Sign out').trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/sign-in'))
    expect(shown()).not.toContain('alice')
  })

  it('goes to a plain sign-in after Sign out in Settings', async () => {
    await open('/settings', 'alice name')
    await button('Sign out').trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/sign-in'))
    expect(shown()).not.toContain('alice')
  })

  it('keeps the path once when the API client finds the session expired', async () => {
    await open('/today', 'alice errand')
    isRejectingTokens = true
    await useMeStore()
      .load()
      .catch(() => undefined)
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/sign-in?redirect=/today')
    expect(shown()).not.toContain('alice')
  })

  it('empties every personal store', async () => {
    await open('/today', 'alice errand')
    await useProjectsStore().load()
    await useBoardStore().load(PROJECT_ID)
    emit('SIGNED_OUT', null)
    // Read at once: the data must be gone before anything else can run.
    expect(useMeStore().state).toEqual({ status: 'idle' })
    expect(useProjectsStore().state).toEqual({ status: 'loading' })
    expect(useBoardStore().state).toEqual({ status: 'loading' })
    expect(useTodayStore().state).toEqual({ status: 'loading' })
  })
})

describe('when another tab signs in as someone else', () => {
  it.each(SCREENS)('%s drops the old data and loads the new', async (path, expected) => {
    await open(path, expected)
    isHolding = true
    emit('SIGNED_IN', 'bob')
    await nextTick()
    // Bob's requests are still open: nothing of Alice may fill the gap.
    expect(shown()).not.toContain('alice')
    await flushPromises()
    expect(shown()).not.toContain('alice')
    expect(held.length).toBeGreaterThan(0)
    await releaseHeld()
    await releaseHeld()
    expect(shown()).toContain(expected.replace('alice', 'bob'))
    expect(shown()).not.toContain('alice')
    // The shell outlives the change, so it has to pick up the new profile store.
    expect(wrapper?.get('button[aria-haspopup="menu"]').attributes('aria-label')).toContain(
      'bob name',
    )
  })

  it.each(SCREENS)('%s shows nothing old when the new requests fail', async (path, expected) => {
    await open(path, expected)
    isFailing = true
    emit('SIGNED_IN', 'bob')
    await flushPromises()
    expect(wrapper?.find('[role="alert"]').exists()).toBe(true)
    expect(shown()).not.toContain('alice')
  })
})

describe("the previous user's late responses", () => {
  const STORES = [
    ['me', '/settings', () => useMeStore().load(), () => useMeStore().state],
    ['projects', '/projects', () => useProjectsStore().load(), () => useProjectsStore().state],
    ['board', BOARD_PATH, () => useBoardStore().load(PROJECT_ID), () => useBoardStore().state],
    ['today', '/today', () => useTodayStore().load(), () => useTodayStore().state],
  ] as const

  it.each(STORES)('never reach the %s store', async (_, path, load, read) => {
    await open(path, 'alice')
    isHolding = true
    const late = load()
    await flushPromises()
    expect(held.length).toBeGreaterThan(0)
    const releaseAlice = held.splice(0)

    isHolding = false
    emit('SIGNED_IN', 'bob')
    await flushPromises()
    releaseAlice.forEach((release) => release())
    await late
    await flushPromises()

    expect(JSON.stringify(read()).toLowerCase()).toContain('bob')
    expect(JSON.stringify(read()).toLowerCase()).not.toContain('alice')
    expect(shown()).not.toContain('alice')
  })

  it.each(STORES)('do not refill the %s store after sign-out', async (_, path, load, read) => {
    await open(path, 'alice')
    isHolding = true
    const late = load()
    await flushPromises()
    emit('SIGNED_OUT', null)
    await releaseHeld()
    await late
    expect(JSON.stringify(read()).toLowerCase()).not.toContain('alice')
  })
})

describe('events for the same user', () => {
  it.each(['TOKEN_REFRESHED', 'SIGNED_IN', 'USER_UPDATED'])(
    '%s clears and reloads nothing',
    async (event) => {
      const view = await open('/today', 'alice errand')
      const store = useTodayStore()
      const row = view.get('li').element
      rpc.mockClear()
      emit(event, 'alice')
      expect(useTodayStore()).toBe(store)
      await flushPromises()
      expect(view.get('li').element).toBe(row)
      expect(view.text()).not.toContain('Loading')
      expect(rpc).not.toHaveBeenCalled()
    },
  )
})

describe('a renewed token for the same user', () => {
  it('loads the list once more, without blanking it', async () => {
    const view = await open('/today', 'alice errand')
    const row = view.get('li').element
    rpc.mockClear()
    listener('TOKEN_REFRESHED', { ...sessionOf('alice'), access_token: 'renewed' })
    await flushPromises()
    expect(listLoads()).toBe(1)
    expect(view.get('li').element).toBe(row)
  })

  it('is not what a change of user looks like: the new screen loads once', async () => {
    await open('/today', 'alice errand')
    rpc.mockClear()
    emit('SIGNED_IN', 'bob')
    await flushPromises()
    expect(listLoads()).toBe(1)
  })
})

describe('the rest of the rule', () => {
  it('forgets a rejected session but keeps what it knows about the server', async () => {
    await open('/today', 'alice errand')
    const serverStatus = useServerStatusStore()
    serverStatus.report('degraded')
    serverStatus.setSessionRejected(true)
    emit('SIGNED_OUT', null)
    expect(serverStatus.isSessionRejected).toBe(false)
    expect(serverStatus.status).toBe('degraded')
  })

  it('covers a store nobody registered for it', async () => {
    await open('/today', 'alice errand')
    const useInvitesStore = defineStore('invites', () => ({ pending: 0 }))
    const before = useInvitesStore(getActivePinia())
    emit('SIGNED_IN', 'bob')
    expect(useInvitesStore(getActivePinia())).not.toBe(before)
  })
})
