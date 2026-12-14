// Tests for App wiring: banner Retry re-runs an authenticated call while the session is rejected.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const getMe = vi.hoisted(() => vi.fn())
const getHealth = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', () => ({ getMe, getHealth }))
vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
      onAuthStateChange: vi
        .fn()
        .mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  },
}))
vi.mock('vue-router', () => ({
  useRoute: () => ({ meta: { requiresAuth: true } }),
  useRouter: () => ({ replace: vi.fn() }),
  RouterView: { template: '<div />' },
  RouterLink: { template: '<a><slot /></a>' },
}))
vi.mock('@/composables/useServerStatusPolling', () => ({ useServerStatusPolling: vi.fn() }))

import App from '@/App.vue'
import { useServerStatusStore } from '@/stores/serverStatus'

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  getHealth.mockResolvedValue('online')
  getMe.mockResolvedValue({
    id: 'u1',
    email: 'a@b.co',
    display_name: 'Ann',
    avatar_url: null,
    timezone: 'UTC',
  })
})

describe('App banner Retry', () => {
  it('reloads the profile when the session was rejected', async () => {
    useServerStatusStore().setSessionRejected(true)
    const wrapper = mount(App, { global: { stubs: { UpdatePrompt: true } } })
    await flushPromises()
    const retry = wrapper.findAll('button').find((b) => b.text() === 'Retry')
    expect(retry).toBeDefined()
    await retry?.trigger('click')
    await flushPromises()
    expect(getMe).toHaveBeenCalledTimes(1)
  })

  it('only checks health when the session was not rejected', async () => {
    useServerStatusStore().report('offline')
    const wrapper = mount(App, { global: { stubs: { UpdatePrompt: true } } })
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((b) => b.text() === 'Retry')
      ?.trigger('click')
    await flushPromises()
    expect(getHealth).toHaveBeenCalled()
    expect(getMe).not.toHaveBeenCalled()
  })
})
