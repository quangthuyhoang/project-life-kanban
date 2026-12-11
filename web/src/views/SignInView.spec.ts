// Tests for SignInView: redirect is saved before sign-in starts, and errors are shown.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  signInWithOAuth: vi.fn(),
  signInWithOtp: vi.fn(),
  signOut: vi.fn(),
}))
vi.mock('@/lib/supabase', () => ({ supabase: { auth } }))

import SignInView from '@/views/SignInView.vue'
import { consumeRedirect } from '@/lib/redirect'

async function mountAt(url: string): Promise<ReturnType<typeof mount>> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/sign-in', component: SignInView }],
  })
  await router.push(url)
  return mount(SignInView, { global: { plugins: [router, createPinia()] } })
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

describe('SignInView', () => {
  it('stores the redirect before the Google sign-in starts', async () => {
    let storedDuringCall: string | null = null
    auth.signInWithOAuth.mockImplementation(() => {
      storedDuringCall = consumeRedirect()
      return Promise.resolve({ error: null })
    })
    const wrapper = await mountAt('/sign-in?redirect=/projects')
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(storedDuringCall).toBe('/projects')
  })

  it('shows an alert when sign-in fails', async () => {
    auth.signInWithOAuth.mockResolvedValue({ error: { message: 'nope' } })
    const wrapper = await mountAt('/sign-in')
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Sign-in failed')
  })

  it('shows a friendly message after a failed callback', async () => {
    const wrapper = await mountAt('/sign-in?error=callback')
    expect(wrapper.get('[role="alert"]').text()).toContain('could not finish signing you in')
  })
})
