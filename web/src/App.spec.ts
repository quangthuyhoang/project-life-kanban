// Tests for App: protected routes render inside the shell, sign-in does not, and the banner Retry
// re-runs an authenticated call while the session is rejected.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

const auth = vi.hoisted(() => ({ getSession: vi.fn(), onAuthStateChange: vi.fn() }))
const getMe = vi.hoisted(() => vi.fn())
const getHealth = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ supabase: { auth } }))
vi.mock('virtual:pwa-register/vue', () => ({
  useRegisterSW: () => ({
    needRefresh: ref(false),
    offlineReady: ref(false),
    updateServiceWorker: vi.fn(),
  }),
}))
vi.mock('@/api/client', () => ({ getHealth, getMe }))

import App from '@/App.vue'
import { useAuthStore } from '@/stores/auth'
import { useServerStatusStore } from '@/stores/serverStatus'

async function mountAt(path: string): Promise<{
  wrapper: ReturnType<typeof mount>
  pinia: ReturnType<typeof createPinia>
}> {
  const stub = { template: '<p>page</p>' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/sign-in', component: stub },
      { path: '/today', component: stub, meta: { requiresAuth: true } },
    ],
  })
  await router.push(path)
  const pinia = createPinia()
  // These routes have no guard, so start the session as the real router would.
  await useAuthStore(pinia).init()
  const wrapper = mount(App, { global: { plugins: [router, pinia] } })
  await flushPromises()
  return { wrapper, pinia }
}

beforeEach(() => {
  vi.clearAllMocks()
  const session = { access_token: 't', user: { id: 'u1', email: 'a@b.co' } }
  auth.getSession.mockResolvedValue({ data: { session }, error: null })
  auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } })
  getHealth.mockResolvedValue('online')
  getMe.mockResolvedValue({
    id: 'u1',
    email: 'a@b.co',
    display_name: 'Ann',
    avatar_url: null,
    timezone: 'UTC',
  })
})

describe('App', () => {
  it('wraps protected routes in the app shell', async () => {
    const { wrapper } = await mountAt('/today')
    expect(wrapper.find('nav[aria-label="Main"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('renders sign-in without the app shell', async () => {
    const { wrapper } = await mountAt('/sign-in')
    expect(wrapper.find('nav').exists()).toBe(false)
    expect(wrapper.text()).toContain('page')
    wrapper.unmount()
  })
})

describe('App when the session changes without a navigation', () => {
  const stub = { template: '<p>page</p>' }
  const user = { access_token: 't', user: { id: 'u1', email: 'a@b.co' } }

  async function mountWith(session: object | null, path: string) {
    auth.getSession.mockResolvedValue({ data: { session }, error: null })
    let finishLoading: () => void = () => undefined
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/sign-in', name: 'sign-in', component: stub },
        { path: '/auth/callback', name: 'auth-callback', component: stub },
        { path: '/today', name: 'today', component: stub, meta: { requiresAuth: true } },
        { path: '/settings', name: 'settings', component: stub, meta: { requiresAuth: true } },
        {
          // A screen whose chunk arrives when the test says so.
          path: '/slow',
          name: 'slow',
          component: () =>
            new Promise<typeof stub>((resolve) => (finishLoading = () => resolve(stub))),
          meta: { requiresAuth: true },
        },
      ],
    })
    const pinia = createPinia()
    await useAuthStore(pinia).init()
    const wrapper = mount(App, { global: { plugins: [router, pinia] } })
    const arrived = router.push(path)
    await flushPromises()
    const emit = async (event: string, next: object | null): Promise<void> => {
      const listener = auth.onAuthStateChange.mock.calls[0]?.[0] as (e: string, s: unknown) => void
      listener(event, next)
      await flushPromises()
    }
    const finish = async (): Promise<void> => {
      finishLoading()
      await arrived
      await flushPromises()
    }
    return { wrapper, router, emit, finish }
  }

  it('leaves a screen that finishes opening after the session was rejected', async () => {
    const { wrapper, router, emit, finish } = await mountWith(user, '/slow')
    await emit('SIGNED_OUT', null)
    await finish()
    expect(router.currentRoute.value.fullPath).toBe('/sign-in?redirect=/slow')
    expect(wrapper.text()).toContain('page')
    wrapper.unmount()
  })

  it.each([
    ['/sign-in', '/today'],
    ['/sign-in?redirect=/settings', '/settings'],
    ['/sign-in?redirect=//evil.example', '/today'],
  ])('leaves %s for %s when a user appears', async (path, target) => {
    const { wrapper, router, emit } = await mountWith(null, path)
    await emit('SIGNED_IN', user)
    expect(router.currentRoute.value.fullPath).toBe(target)
    wrapper.unmount()
  })

  it('does not take the saved redirect from the tab that is signing in', async () => {
    const saved = JSON.stringify({ path: '/settings', savedAt: Date.now() })
    localStorage.setItem('auth.redirect', saved)
    const { wrapper, emit } = await mountWith(null, '/sign-in')
    await emit('SIGNED_IN', user)
    expect(localStorage.getItem('auth.redirect')).toBe(saved)
    localStorage.clear()
    wrapper.unmount()
  })

  it('leaves the callback route to finish by itself', async () => {
    const { wrapper, router, emit } = await mountWith(null, '/auth/callback')
    await emit('SIGNED_IN', user)
    expect(router.currentRoute.value.name).toBe('auth-callback')
    wrapper.unmount()
  })
})

describe('App banner Retry', () => {
  it('reloads the profile when the session was rejected', async () => {
    const { wrapper, pinia } = await mountAt('/today')
    useServerStatusStore(pinia).setSessionRejected(true)
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Retry')
      ?.trigger('click')
    await flushPromises()
    expect(getMe).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('only checks health when the session was not rejected', async () => {
    getHealth.mockResolvedValue('offline')
    const { wrapper } = await mountAt('/today')
    const callsBefore = getHealth.mock.calls.length
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Retry')
      ?.trigger('click')
    await flushPromises()
    expect(getHealth.mock.calls.length).toBeGreaterThan(callsBefore)
    expect(getMe).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
