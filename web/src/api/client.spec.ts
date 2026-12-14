// Tests for the API client: bearer from the live session, 401 refresh/retry, 503, health mapping.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  refreshSession: vi.fn(),
  onAuthStateChange: vi.fn(),
  signOut: vi.fn(),
}))
const routerMock = vi.hoisted(() => ({
  replace: vi.fn(),
  currentRoute: { value: { fullPath: '/projects' } },
}))
vi.mock('@/lib/supabase', () => ({ supabase: { auth } }))
vi.mock('@/config', () => ({ config: { apiBaseUrl: 'http://api.test/' } }))
vi.mock('@/router', () => ({ router: routerMock }))

import { ApiError, apiFetch, getHealth, getMe } from '@/api/client'
import { useServerStatusStore } from '@/stores/serverStatus'
import type { Me } from '@/api/types'

const ME = {
  id: 'u1',
  email: 'a@b.co',
  display_name: 'Ann',
  avatar_url: null,
  timezone: 'UTC',
} satisfies Me
const fetchMock = vi.fn<typeof fetch>()

function json(status: number, body: unknown = {}): Response {
  return new Response(JSON.stringify(body), { status })
}

function tokenOf(call: number): string | null {
  const init = fetchMock.mock.calls[call]?.[1]
  return new Headers(init?.headers).get('Authorization')
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', fetchMock)
  setActivePinia(createPinia())
  auth.getSession.mockResolvedValue({ data: { session: { access_token: 'live' } }, error: null })
  auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } })
  auth.signOut.mockResolvedValue({ error: null })
  routerMock.replace.mockResolvedValue(undefined)
})

describe('getMe', () => {
  it('sends the bearer token from the current session to the API base URL', async () => {
    fetchMock.mockResolvedValue(json(200, ME))
    expect(await getMe()).toEqual(ME)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://api.test/api/me')
    expect(tokenOf(0)).toBe('Bearer live')
  })

  it('refreshes once on 401 and retries with the new token without signing out', async () => {
    fetchMock.mockResolvedValueOnce(json(401)).mockResolvedValueOnce(json(200, ME))
    auth.refreshSession.mockResolvedValue({
      data: { session: { access_token: 'fresh' } },
      error: null,
    })
    expect(await getMe()).toEqual(ME)
    expect(tokenOf(1)).toBe('Bearer fresh')
    expect(auth.signOut).not.toHaveBeenCalled()
  })

  it('signs out and redirects to sign-in with the current path when the refresh is invalid', async () => {
    fetchMock.mockResolvedValue(json(401))
    auth.refreshSession.mockResolvedValue({ data: { session: null }, error: { message: 'bad' } })
    await expect(getMe()).rejects.toMatchObject({ status: 401, isSessionRejected: false })
    expect(auth.signOut).toHaveBeenCalled()
    expect(routerMock.replace).toHaveBeenCalledWith({
      name: 'sign-in',
      query: { redirect: '/projects' },
    })
  })

  it('stays signed in and marks the server degraded on 401, good refresh, 401', async () => {
    fetchMock.mockResolvedValue(json(401))
    auth.refreshSession.mockResolvedValue({
      data: { session: { access_token: 'fresh' } },
      error: null,
    })
    await expect(getMe()).rejects.toMatchObject({ status: 401, isSessionRejected: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(auth.refreshSession).toHaveBeenCalledTimes(1)
    expect(auth.signOut).not.toHaveBeenCalled()
    expect(routerMock.replace).not.toHaveBeenCalled()
    expect(useServerStatusStore().effectiveStatus).toBe('degraded')
  })

  it('clears the rejected-session flag once an authenticated call succeeds', async () => {
    useServerStatusStore().setSessionRejected(true)
    fetchMock.mockResolvedValue(json(200, ME))
    await getMe()
    expect(useServerStatusStore().isSessionRejected).toBe(false)
  })

  it('clears the rejected-session flag on a 404 because the API accepted the token', async () => {
    useServerStatusStore().setSessionRejected(true)
    fetchMock.mockResolvedValue(json(404))
    await expect(getMe()).rejects.toMatchObject({ status: 404 })
    expect(useServerStatusStore().isSessionRejected).toBe(false)
  })

  it('signs out when the refresh is rejected', async () => {
    fetchMock.mockResolvedValue(json(401))
    auth.refreshSession.mockResolvedValue({ data: { session: null }, error: { message: 'bad' } })
    await expect(getMe()).rejects.toBeInstanceOf(ApiError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(auth.signOut).toHaveBeenCalled()
  })

  it('does not sign out when the refresh fails because the network is down', async () => {
    fetchMock.mockResolvedValue(json(401))
    auth.refreshSession.mockResolvedValue({
      data: { session: null },
      error: { __isAuthError: true, name: 'AuthRetryableFetchError', status: 0, message: 'x' },
    })
    await expect(getMe()).rejects.toMatchObject({ status: 0 })
    expect(auth.signOut).not.toHaveBeenCalled()
  })

  it('marks the server degraded on 503 and never signs out', async () => {
    fetchMock.mockResolvedValue(json(503))
    await expect(getMe()).rejects.toMatchObject({ status: 503 })
    expect(useServerStatusStore().effectiveStatus).toBe('degraded')
    expect(auth.signOut).not.toHaveBeenCalled()
    expect(auth.refreshSession).not.toHaveBeenCalled()
  })

  it('surfaces 404 as an ApiError without signing out', async () => {
    fetchMock.mockResolvedValue(json(404))
    await expect(getMe()).rejects.toMatchObject({ status: 404 })
    expect(auth.signOut).not.toHaveBeenCalled()
  })

  it('maps a network failure to status 0 and marks the server offline', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(getMe()).rejects.toMatchObject({ status: 0 })
    expect(useServerStatusStore().status).toBe('offline')
  })

  it('rejects a response that is not a profile', async () => {
    fetchMock.mockResolvedValue(json(200, { nope: true }))
    await expect(getMe()).rejects.toBeInstanceOf(ApiError)
  })

  it('rejects a profile that is missing email', async () => {
    fetchMock.mockResolvedValue(json(200, { ...ME, email: undefined }))
    await expect(getMe()).rejects.toBeInstanceOf(ApiError)
  })

  it('rejects a profile whose avatar_url has the wrong type', async () => {
    fetchMock.mockResolvedValue(json(200, { ...ME, avatar_url: 42 }))
    await expect(getMe()).rejects.toBeInstanceOf(ApiError)
  })
})

describe('apiFetch', () => {
  const identity = (value: unknown): unknown => value

  it('sends the bearer header from the live session', async () => {
    fetchMock.mockResolvedValue(json(200, { ok: true }))
    expect(await apiFetch('/api/x', { method: 'GET' }, identity)).toEqual({ ok: true })
    expect(tokenOf(0)).toBe('Bearer live')
  })

  it('sets Content-Type and the body on a POST with JSON', async () => {
    fetchMock.mockResolvedValue(json(200, {}))
    await apiFetch('/api/x', { method: 'POST', body: JSON.stringify({ a: 1 }) }, identity)
    const init = fetchMock.mock.calls[0]?.[1]
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json')
    expect(init?.body).toBe('{"a":1}')
    expect(init?.method).toBe('POST')
  })

  it("carries FastAPI's detail on an error such as 409", async () => {
    fetchMock.mockResolvedValue(json(409, { detail: { code: 'version_conflict' } }))
    await expect(apiFetch('/api/x', { method: 'PATCH' }, identity)).rejects.toMatchObject({
      status: 409,
      detail: { code: 'version_conflict' },
    })
  })

  it('returns on 204 without parsing a body', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    const parse = vi.fn((value: unknown) => value)
    expect(await apiFetch('/api/x', { method: 'DELETE' }, parse)).toBeUndefined()
    expect(parse).toHaveBeenCalledWith(undefined)
  })
})

describe('getHealth', () => {
  it('returns online for 200 without sending credentials', async () => {
    fetchMock.mockResolvedValue(json(200))
    expect(await getHealth()).toBe('online')
    expect(tokenOf(0)).toBeNull()
  })

  it('returns degraded for 503', async () => {
    fetchMock.mockResolvedValue(json(503))
    expect(await getHealth()).toBe('degraded')
  })

  it('returns offline when the request fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    expect(await getHealth()).toBe('offline')
  })

  it('returns offline when the request times out', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('abort')))
        }),
    )
    const result = getHealth()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await result).toBe('offline')
    vi.useRealTimers()
  })
})
