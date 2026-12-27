// Tests for the auth store and the router guard, mocking the Supabase client at the boundary.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory } from 'vue-router'

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  refreshSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  signInWithOAuth: vi.fn(),
  signInWithOtp: vi.fn(),
  signOut: vi.fn(),
}))
vi.mock('@/lib/supabase', () => ({ supabase: { auth } }))

import { useAuthStore } from '@/stores/auth'
import { createAppRouter } from '@/router'

const SESSION = { access_token: 'tok', user: { id: 'u1' } }
const NETWORK_ERROR = {
  __isAuthError: true,
  name: 'AuthRetryableFetchError',
  status: 0,
  message: 'x',
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  vi.stubEnv('BASE_URL', '/project-life-kanban/')
  setActivePinia(createPinia())
  auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
  auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } })
  auth.signInWithOAuth.mockResolvedValue({ error: null })
  auth.signInWithOtp.mockResolvedValue({ error: null })
})

describe('auth store', () => {
  it('init is idempotent and registers one listener', async () => {
    const store = useAuthStore()
    await Promise.all([store.init(), store.init()])
    await store.init()
    expect(auth.getSession).toHaveBeenCalledTimes(1)
    expect(auth.onAuthStateChange).toHaveBeenCalledTimes(1)
    expect(store.ready).toBe(true)
  })

  it('exposes the session, user and access token after init', async () => {
    auth.getSession.mockResolvedValue({ data: { session: SESSION }, error: null })
    const store = useAuthStore()
    await store.init()
    expect(store.isSignedIn).toBe(true)
    expect(store.user?.id).toBe('u1')
  })

  it('keeps the stored session when the refresh fails with a network error', async () => {
    localStorage.setItem('life-kanban-auth', JSON.stringify({ ...SESSION, refresh_token: 'r' }))
    auth.getSession.mockResolvedValue({ data: { session: null }, error: NETWORK_ERROR })
    const store = useAuthStore()
    await store.init()
    expect(store.isSignedIn).toBe(true)
    expect(store.user?.id).toBe('u1')
  })

  it('is not signed out by the null INITIAL_SESSION event emitted after a failed refresh', async () => {
    localStorage.setItem('life-kanban-auth', JSON.stringify({ ...SESSION, refresh_token: 'r' }))
    auth.getSession.mockResolvedValue({ data: { session: null }, error: NETWORK_ERROR })
    const store = useAuthStore()
    await store.init()
    auth.onAuthStateChange.mock.calls[0]?.[0]('INITIAL_SESSION', null)
    expect(store.isSignedIn).toBe(true)
  })

  it('is signed out when a network error has no stored session', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null }, error: NETWORK_ERROR })
    const store = useAuthStore()
    await store.init()
    expect(store.isSignedIn).toBe(false)
  })

  it('is signed out when getSession fails with a definitive auth error', async () => {
    localStorage.setItem('life-kanban-auth', JSON.stringify({ ...SESSION, refresh_token: 'r' }))
    auth.getSession.mockResolvedValue({
      data: { session: null },
      error: { __isAuthError: true, name: 'AuthApiError', status: 400, message: 'bad' },
    })
    const store = useAuthStore()
    await store.init()
    expect(store.isSignedIn).toBe(false)
  })

  it('getCredentials reads the current session, not a cached value', async () => {
    auth.getSession.mockResolvedValue({ data: { session: SESSION }, error: null })
    const store = useAuthStore()
    await store.init()
    const next = { access_token: 'new', user: { id: 'u2' } }
    auth.getSession.mockResolvedValue({ data: { session: next }, error: null })
    expect(await store.getCredentials()).toEqual({ status: 'ok', token: 'new', userId: 'u2' })
  })

  it('getCredentials tells a missing session from an unreachable one', async () => {
    const store = useAuthStore()
    expect(await store.getCredentials()).toEqual({ status: 'none' })
    auth.getSession.mockResolvedValue({ data: { session: null }, error: NETWORK_ERROR })
    expect(await store.getCredentials()).toEqual({ status: 'network' })
  })

  it('refreshAccessToken reports ok, invalid and network outcomes', async () => {
    const store = useAuthStore()
    auth.refreshSession.mockResolvedValue({ data: { session: SESSION }, error: null })
    expect(await store.refreshAccessToken()).toEqual({ status: 'ok', token: 'tok' })
    auth.refreshSession.mockResolvedValue({ data: { session: null }, error: { message: 'bad' } })
    expect(await store.refreshAccessToken()).toEqual({ status: 'invalid' })
    auth.refreshSession.mockResolvedValue({
      data: { session: null },
      error: { __isAuthError: true, name: 'AuthRetryableFetchError', status: 0, message: 'x' },
    })
    expect(await store.refreshAccessToken()).toEqual({ status: 'network' })
  })

  it('signInWithGoogle requests the google provider with the callback URL', async () => {
    const result = await useAuthStore().signInWithGoogle()
    expect(result).toEqual({ ok: true })
    const arg = auth.signInWithOAuth.mock.calls[0]?.[0]
    expect(arg.provider).toBe('google')
    expect(arg.options.redirectTo).toMatch(/\/project-life-kanban\/auth\/callback$/)
  })

  it('signOut succeeds when the local session is cleared despite a network error', async () => {
    auth.getSession.mockResolvedValue({ data: { session: SESSION }, error: null })
    const store = useAuthStore()
    await store.init()
    const listener = auth.onAuthStateChange.mock.calls[0]?.[0]
    auth.signOut.mockImplementation(() => {
      listener('SIGNED_OUT', null)
      return Promise.resolve({ error: { message: 'network' } })
    })
    expect(await store.signOut()).toEqual({ ok: true })
    expect(store.isSignedIn).toBe(false)
  })

  it('signOut reports the error while the session is still present', async () => {
    auth.getSession.mockResolvedValue({ data: { session: SESSION }, error: null })
    const store = useAuthStore()
    await store.init()
    auth.signOut.mockResolvedValue({ error: { message: 'boom' } })
    expect(await store.signOut()).toEqual({ ok: false, error: 'boom' })
  })

  it('signInWithEmail returns the error as a value', async () => {
    auth.signInWithOtp.mockResolvedValue({ error: { message: 'boom' } })
    expect(await useAuthStore().signInWithEmail('a@b.co')).toEqual({ ok: false, error: 'boom' })
  })
})

describe('auth store start with a stored session', () => {
  const stored = { ...SESSION, refresh_token: 'r' }
  type Result = { data: { session: unknown }; error: unknown }
  let resolveSession: (r: Result) => void

  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.setItem('life-kanban-auth', JSON.stringify(stored))
    auth.getSession.mockReturnValue(
      new Promise<Result>((resolve) => {
        resolveSession = resolve
      }),
    )
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('opens at once with the stored session when the device is offline', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    const store = useAuthStore()
    await store.init()
    expect(store.isSignedIn).toBe(true)
  })

  it('falls back to the stored session after the timeout when online', async () => {
    vi.stubGlobal('navigator', { onLine: true })
    const store = useAuthStore()
    let done = false
    const init = store.init().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(2000)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(600)
    await init
    expect(store.isSignedIn).toBe(true)
  })

  it('ignores a late retryable error', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    const store = useAuthStore()
    await store.init()
    resolveSession({ data: { session: null }, error: NETWORK_ERROR })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.isSignedIn).toBe(true)
  })

  it('signs out on a late definitive auth error', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    const store = useAuthStore()
    await store.init()
    resolveSession({
      data: { session: null },
      error: { __isAuthError: true, name: 'AuthApiError', status: 400, message: 'bad' },
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.isSignedIn).toBe(false)
  })

  it('applies a late session', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    const store = useAuthStore()
    await store.init()
    resolveSession({ data: { session: { ...SESSION, access_token: 'fresh' } }, error: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.session?.access_token).toBe('fresh')
  })

  it('keeps a cross-tab SIGNED_OUT that arrives before the timeout fallback', async () => {
    vi.stubGlobal('navigator', { onLine: true })
    const store = useAuthStore()
    const init = store.init()
    await vi.advanceTimersByTimeAsync(1000)
    auth.onAuthStateChange.mock.calls[0]?.[0]('SIGNED_OUT', null)
    await vi.advanceTimersByTimeAsync(2000)
    await init
    expect(store.isSignedIn).toBe(false)
  })

  it('keeps an auth event that arrives before a late result', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    const store = useAuthStore()
    await store.init()
    auth.onAuthStateChange.mock.calls[0]?.[0]('TOKEN_REFRESHED', {
      ...SESSION,
      access_token: 'event',
    })
    resolveSession({ data: { session: { ...SESSION, access_token: 'late' } }, error: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.session?.access_token).toBe('event')
  })

  it('ignores a late result once the fallback session was replaced', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    const store = useAuthStore()
    await store.init()
    store.session = null
    resolveSession({ data: { session: { ...SESSION, access_token: 'late' } }, error: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.isSignedIn).toBe(false)
  })

  it('waits for getSession without a timeout when nothing is stored', async () => {
    localStorage.clear()
    vi.stubGlobal('navigator', { onLine: true })
    const store = useAuthStore()
    let done = false
    const init = store.init().then(() => (done = true))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(done).toBe(false)
    resolveSession({ data: { session: SESSION }, error: null })
    await init
    expect(store.isSignedIn).toBe(true)
  })
})

describe('router guard', () => {
  it('sends an unauthenticated user from /projects to sign-in with a redirect', async () => {
    const router = createAppRouter(createMemoryHistory('/project-life-kanban/'))
    await router.push('/projects')
    expect(router.currentRoute.value.fullPath).toBe('/sign-in?redirect=/projects')
    expect(router.currentRoute.value.query.redirect).toBe('/projects')
  })

  it('sends a signed-in user from /sign-in to /today', async () => {
    auth.getSession.mockResolvedValue({ data: { session: SESSION }, error: null })
    const router = createAppRouter(createMemoryHistory('/project-life-kanban/'))
    await router.push('/sign-in')
    expect(router.currentRoute.value.path).toBe('/today')
  })

  it('lets a signed-in user reach a protected route', async () => {
    auth.getSession.mockResolvedValue({ data: { session: SESSION }, error: null })
    const router = createAppRouter(createMemoryHistory('/project-life-kanban/'))
    await router.push('/projects')
    expect(router.currentRoute.value.path).toBe('/projects')
  })
})
