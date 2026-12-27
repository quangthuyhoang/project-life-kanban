// Tests for the entry point: the mounted app uses the Pinia that clears data between users.
import { expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { getActivePinia } from 'pinia'

type Listener = (event: string, session: unknown) => void

const auth = vi.hoisted(() => ({ getSession: vi.fn(), onAuthStateChange: vi.fn() }))
vi.mock('@/lib/supabase', () => ({ supabase: { auth } }))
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
  getHealth: vi.fn().mockResolvedValue('online'),
  // The Today screen it lands on may still be loading when the test ends.
  getMe: vi.fn(() => new Promise(() => undefined)),
  ApiError: class ApiError extends Error {},
}))

it('clears data stores when the signed-in user changes', async () => {
  let listener: Listener = () => undefined
  auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
  auth.onAuthStateChange.mockImplementation((next: Listener) => (listener = next))
  document.body.innerHTML = '<div id="app"></div>'
  await import('@/main')
  await flushPromises()
  const { useTodayStore } = await import('@/stores/today')
  const before = useTodayStore(getActivePinia())

  listener('SIGNED_IN', { user: { id: 'u1' } })

  expect(useTodayStore(getActivePinia())).not.toBe(before)
})
