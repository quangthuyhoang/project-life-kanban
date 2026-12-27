// Tests for the board route's wiring: the real router and App around BoardView.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, type Router } from 'vue-router'

const auth = vi.hoisted(() => ({ getSession: vi.fn(), onAuthStateChange: vi.fn() }))
const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
vi.mock('@/lib/supabase', () => ({ supabase: { auth, from: db.from } }))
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
vi.mock('@/api/client', () => ({
  getMe: vi.fn().mockResolvedValue({ display_name: 'Ann', avatar_url: null, timezone: 'UTC' }),
  getHealth: vi.fn().mockResolvedValue('online'),
  ApiError: class ApiError extends Error {},
}))

import App from '@/App.vue'
import AppShell from '@/components/AppShell.vue'
import { createAppRouter } from '@/router'
import { makeCard, makeColumn, makeProject, PROJECT_ID } from '@/stores/board.fixtures'

const BOARD_PATH = `/projects/${PROJECT_ID}`

async function visit(path: string): Promise<{ router: Router; wrapper: ReturnType<typeof mount> }> {
  const router = createAppRouter(createMemoryHistory())
  await router.push(path)
  const wrapper = mount(App, { global: { plugins: [router] } })
  await flushPromises()
  return { router, wrapper }
}

function signIn(isSignedIn: boolean): void {
  const session = isSignedIn ? { access_token: 't', user: { id: 'u1', email: 'a@b.co' } } : null
  auth.getSession.mockResolvedValue({ data: { session }, error: null })
}

beforeEach(() => {
  setActivePinia(createPinia())
  db.reset()
  db.tables.projects = [{ ...makeProject() }]
  db.tables.board_columns = [makeColumn()]
  db.tables.cards = [makeCard()]
  auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } })
})

describe('board route', () => {
  it('shows the board in a full-height shell under the Projects tab', async () => {
    signIn(true)
    const { wrapper } = await visit(BOARD_PATH)
    // The view is lazy-loaded, so wait for its data to arrive.
    await vi.waitFor(() => expect(wrapper.get('h1').text()).toBe('House'))
    const tabs = wrapper.findAll('nav[aria-label="Main"] a')
    expect(tabs.map((tab) => tab.attributes('aria-current'))).toEqual([
      undefined,
      'true',
      undefined,
    ])
    expect(wrapper.getComponent(AppShell).props('isFullHeight')).toBe(true)
    wrapper.unmount()
  })

  it('sends a signed-out visitor to sign-in and keeps the path', async () => {
    signIn(false)
    const { router, wrapper } = await visit(BOARD_PATH)
    expect(router.currentRoute.value.name).toBe('sign-in')
    expect(router.currentRoute.value.query.redirect).toBe(BOARD_PATH)
    wrapper.unmount()
  })
})
