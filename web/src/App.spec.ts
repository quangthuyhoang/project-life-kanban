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
