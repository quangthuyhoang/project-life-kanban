// Tests for App: protected routes render inside the shell, sign-in does not.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

const auth = vi.hoisted(() => ({ getSession: vi.fn(), onAuthStateChange: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth } }))
vi.mock('virtual:pwa-register/vue', () => ({
  useRegisterSW: () => ({
    needRefresh: ref(false),
    offlineReady: ref(false),
    updateServiceWorker: vi.fn(),
  }),
}))
vi.mock('@/api/client', () => ({ getHealth: vi.fn().mockResolvedValue('online') }))

import App from '@/App.vue'

async function mountAt(path: string): Promise<ReturnType<typeof mount>> {
  const stub = { template: '<p>page</p>' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/sign-in', component: stub },
      { path: '/today', component: stub, meta: { requiresAuth: true } },
    ],
  })
  await router.push(path)
  const wrapper = mount(App, { global: { plugins: [router, createPinia()] } })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
  auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } })
})

describe('App', () => {
  it('wraps protected routes in the app shell', async () => {
    const wrapper = await mountAt('/today')
    expect(wrapper.find('nav[aria-label="Main"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('renders sign-in without the app shell', async () => {
    const wrapper = await mountAt('/sign-in')
    expect(wrapper.find('nav').exists()).toBe(false)
    expect(wrapper.text()).toContain('page')
    wrapper.unmount()
  })
})
