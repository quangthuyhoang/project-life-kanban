// Tests for the auth callback view: redirect after sign-in and the timeout fallback.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
}))
vi.mock('@/lib/supabase', () => ({ supabase: { auth } }))

import AuthCallbackView from '@/views/AuthCallbackView.vue'
import { useAuthStore } from '@/stores/auth'
import { saveRedirect } from '@/lib/redirect'

const stub = { template: '<div />' }

function setup(): { router: Router; pinia: Pinia } {
  const pinia = createPinia()
  setActivePinia(pinia)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/auth/callback', component: AuthCallbackView },
      { path: '/today', component: stub },
      { path: '/projects', component: stub },
      { path: '/sign-in', name: 'sign-in', component: stub },
    ],
  })
  return { router, pinia }
}

async function mountOn({ router, pinia }: ReturnType<typeof setup>): Promise<void> {
  await router.push('/auth/callback')
  mount(AuthCallbackView, { global: { plugins: [router, pinia] } })
}

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } })
})
afterEach(() => vi.useRealTimers())

describe('AuthCallbackView', () => {
  it('returns to the saved redirect once a session exists', async () => {
    auth.getSession.mockResolvedValue({
      data: { session: { access_token: 't', user: {} } },
      error: null,
    })
    saveRedirect('/projects')
    const ctx = setup()
    const { router } = ctx
    await useAuthStore().init()
    await mountOn(ctx)
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/projects')
  })

  it('goes to sign-in with an error immediately when the exchange already failed', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
    const ctx = setup()
    await useAuthStore().init()
    await mountOn(ctx)
    await flushPromises()
    expect(ctx.router.currentRoute.value.path).toBe('/sign-in')
    expect(ctx.router.currentRoute.value.query.error).toBe('callback')
  })

  it('falls back to sign-in after the timeout if init never finishes', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
    const ctx = setup()
    const { router } = ctx
    auth.getSession.mockReturnValue(new Promise(() => undefined))
    void useAuthStore().init()
    await mountOn(ctx)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(router.currentRoute.value.path).toBe('/sign-in')
    expect(router.currentRoute.value.query.error).toBe('callback')
  })
})
