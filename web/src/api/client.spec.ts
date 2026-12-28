// Tests for the API client: bearer from the live session, 401 refresh/retry, 503, health mapping.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

import {
  ApiError,
  REQUEST_TIMEOUT_MS,
  SESSION_CHECK_MS,
  UserChangedError,
  apiFetch,
  completeCard,
  createCard,
  describeWriteError,
  getHealth,
  getMe,
  updateCard,
} from '@/api/client'
import { makeFullCard } from '@/stores/board.fixtures'
import { useAuthStore } from '@/stores/auth'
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

type Listener = (event: string, session: unknown) => void

interface Session {
  readonly access_token: string
  readonly user: { readonly id: string }
}

const sessionOf = (userId: string, token: string): Session => ({
  access_token: token,
  user: { id: userId },
})

/** What supabase-js holds; the auth store only learns of a change through `listener`. */
let live: Session | null = null
let listener: Listener = () => undefined

const readLive = (): Promise<unknown> => Promise.resolve({ data: { session: live }, error: null })

/** A forced refresh of the live session that succeeds with a new token. */
function refreshTo(token: string): void {
  auth.refreshSession.mockImplementation(() => {
    live = live && sessionOf(live.user.id, token)
    return Promise.resolve({ data: { session: live }, error: null })
  })
}

function json(status: number, body: unknown = {}): Response {
  return new Response(JSON.stringify(body), { status })
}

function tokenOf(call: number): string | null {
  const init = fetchMock.mock.calls[call]?.[1]
  return new Headers(init?.headers).get('Authorization')
}

beforeEach(async () => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', fetchMock)
  setActivePinia(createPinia())
  live = sessionOf('u1', 'live')
  auth.getSession.mockImplementation(readLive)
  auth.onAuthStateChange.mockImplementation((next: Listener) => (listener = next))
  auth.signOut.mockResolvedValue({ error: null })
  routerMock.replace.mockResolvedValue(undefined)
  await useAuthStore().init()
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
    refreshTo('fresh')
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
    refreshTo('fresh')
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

describe('a request is bound to the user who started it', () => {
  const identity = (value: unknown): unknown => value
  const post = (): Promise<unknown> =>
    apiFetch('/api/cards', { method: 'POST', body: '{}' }, identity)

  /** `userId` takes over, or nobody does. Unheard: the auth store has not been told yet. */
  function changeUser(userId: string | null, isHeard = true): void {
    live = userId ? sessionOf(userId, `${userId}-token`) : null
    if (isHeard) listener(userId ? 'SIGNED_IN' : 'SIGNED_OUT', live)
  }

  const CHANGES = [
    ['another user signs in', 'u2', true],
    ['another user signs in, not yet heard of', 'u2', false],
    ['the user signs out', null, true],
    ['the user signs out, not yet heard of', null, false],
  ] as const

  /** Sets a status and returns a check that nothing has touched it. */
  function setStatus(status: 'online' | 'offline', isRejected: boolean): () => void {
    const serverStatus = useServerStatusStore()
    serverStatus.report(status)
    serverStatus.setSessionRejected(isRejected)
    const checkedAt = serverStatus.lastCheckedAt
    return () => {
      expect([serverStatus.status, serverStatus.isSessionRejected]).toEqual([status, isRejected])
      expect(serverStatus.lastCheckedAt).toBe(checkedAt)
    }
  }

  async function expectAbandoned(request: Promise<unknown>): Promise<void> {
    const error: unknown = await request.catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(UserChangedError)
    expect(error).not.toBeInstanceOf(ApiError)
    expect(auth.signOut).not.toHaveBeenCalled()
    expect(routerMock.replace).not.toHaveBeenCalled()
  }

  describe.each(CHANGES)('when %s', (_, userId, isHeard) => {
    const change = (): void => changeUser(userId, isHeard)

    it('before the token is read, sends nothing', async () => {
      const isUntouched = setStatus('online', false)
      auth.getSession.mockImplementationOnce(() => {
        change()
        return readLive()
      })
      await expectAbandoned(post())
      expect(fetchMock).not.toHaveBeenCalled()
      isUntouched()
    })

    it('between a 401 and the refresh, neither refreshes nor retries', async () => {
      const isUntouched = setStatus('online', false)
      fetchMock.mockImplementation(() => {
        change()
        return Promise.resolve(json(401))
      })
      await expectAbandoned(post())
      expect(auth.refreshSession).not.toHaveBeenCalled()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      isUntouched()
    })

    it.each([
      ['succeeds', null],
      ['is rejected', { message: 'bad' }],
      [
        'cannot reach Supabase',
        { __isAuthError: true, name: 'AuthRetryableFetchError', status: 0, message: 'x' },
      ],
    ])('during a refresh that %s, does not retry or sign out', async (_, error) => {
      const isUntouched = setStatus('online', false)
      fetchMock.mockResolvedValue(json(401))
      auth.refreshSession.mockImplementation(() => {
        change()
        return Promise.resolve({ data: { session: error ? null : live }, error })
      })
      await expectAbandoned(post())
      expect(fetchMock).toHaveBeenCalledTimes(1)
      isUntouched()
    })

    it('between the refresh and the retry, does not retry', async () => {
      const isUntouched = setStatus('online', false)
      fetchMock.mockResolvedValue(json(401))
      auth.refreshSession.mockImplementation(() => {
        live = sessionOf('u1', 'fresh')
        const answer = Promise.resolve({ data: { session: live }, error: null })
        // Runs after the refresh has answered and before the client carries on.
        return answer.finally(change)
      })
      await expectAbandoned(post())
      expect(fetchMock).toHaveBeenCalledTimes(1)
      isUntouched()
    })

    it.each([
      ['a 503', () => Promise.resolve(json(503))],
      ['a network error', () => Promise.reject(new TypeError('Failed to fetch'))],
      ['a 409', () => Promise.resolve(json(409))],
    ])('before %s arrives, leaves the server status alone', async (_, answer) => {
      // A 409 would clear a rejected session, the others would change the reachability.
      const isUntouched = setStatus('online', true)
      fetchMock.mockImplementation(() => {
        change()
        return answer()
      })
      await expectAbandoned(post())
      isUntouched()
    })

    it('before the retry is rejected, does not mark the session rejected', async () => {
      const isUntouched = setStatus('online', false)
      refreshTo('fresh')
      fetchMock.mockResolvedValueOnce(json(401)).mockImplementationOnce(() => {
        change()
        return Promise.resolve(json(401))
      })
      await expectAbandoned(post())
      isUntouched()
    })

    it('before a success arrives, resolves without touching the server status', async () => {
      const isUntouched = setStatus('offline', true)
      fetchMock.mockImplementation(() => {
        change()
        return Promise.resolve(json(200, { ok: true }))
      })
      expect(await post()).toEqual({ ok: true })
      isUntouched()
    })
  })

  it.each([
    ['another user signs in', 'u2'],
    ['the user signs out', null],
  ])('sends nothing when %s between reading the token and sending', async (_, userId) => {
    const isUntouched = setStatus('online', false)
    const read = readLive()
    // The token read is the old user's, but the store has moved on by the time it is used.
    auth.getSession.mockImplementationOnce(() => read.finally(() => changeUser(userId)))
    await expectAbandoned(post())
    expect(fetchMock).not.toHaveBeenCalled()
    isUntouched()
  })

  it('sends nothing when nobody is signed in', async () => {
    changeUser(null)
    await expectAbandoned(post())
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports a network error, not a change, when the session cannot be read offline', async () => {
    auth.getSession.mockResolvedValue({
      data: { session: null },
      error: { __isAuthError: true, name: 'AuthRetryableFetchError', status: 0, message: 'x' },
    })
    await expect(post()).rejects.toMatchObject({ name: 'ApiError', status: 0 })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(useServerStatusStore().status).toBe('offline')
  })

  it('judges a late answer by the store when the session cannot be read', async () => {
    const isUntouched = setStatus('online', false)
    fetchMock.mockImplementation(() => {
      changeUser('u2')
      auth.getSession.mockResolvedValue({
        data: { session: null },
        error: { __isAuthError: true, name: 'AuthRetryableFetchError', status: 0, message: 'x' },
      })
      return Promise.resolve(json(503))
    })
    await expectAbandoned(post())
    isUntouched()
  })

  it('retries once, as usual, when the same user gets a new token meanwhile', async () => {
    fetchMock
      .mockImplementationOnce(() => {
        live = sessionOf('u1', 'rotated')
        listener('TOKEN_REFRESHED', live)
        return Promise.resolve(json(401))
      })
      .mockResolvedValueOnce(json(200, { ok: true }))
    refreshTo('fresh')
    expect(await post()).toEqual({ ok: true })
    expect(auth.refreshSession).toHaveBeenCalledTimes(1)
    expect([tokenOf(0), tokenOf(1)]).toEqual(['Bearer live', 'Bearer fresh'])
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('POST')
  })
})

describe('card writes', () => {
  it.each([
    ['createCard', () => createCard('p1', { title: 'T' }), 'POST', '/api/projects/p1/cards'],
    ['updateCard', () => updateCard('c1', { version: 1 }), 'PATCH', '/api/cards/c1'],
    ['completeCard', () => completeCard('c1', 1), 'POST', '/api/cards/c1/complete'],
  ])('%s sends the request and returns the card', async (_name, call, method, path) => {
    fetchMock.mockResolvedValue(json(200, makeFullCard()))
    expect(await call()).toEqual(makeFullCard())
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`http://api.test${path}`)
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe(method)
  })

  it('rejects a response that is not a card', async () => {
    fetchMock.mockResolvedValue(json(200, { id: 'c1' }))
    await expect(completeCard('c1', 1)).rejects.toThrow('Unexpected response')
  })

  it('has a readable message for a version conflict', async () => {
    const detail = { code: 'version_conflict', message: 'x', current_version: 3 }
    fetchMock.mockResolvedValue(json(409, { detail }))
    const error: unknown = await completeCard('c1', 1).catch((e: unknown) => e)
    expect(describeWriteError(error)).toContain('changed somewhere else')
  })
})

describe('a server that never answers', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['a read', () => getMe()],
    ['a write', () => completeCard('c1', 1)],
  ])('gives up on %s, aborting the request', async (_name, call) => {
    let signal: AbortSignal | null | undefined
    fetchMock.mockImplementation((_url, init) => {
      signal = init?.signal
      return new Promise(() => undefined)
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const result = call().catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1)
    expect(signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await result).toMatchObject({ status: 0 })
    expect(signal?.aborted).toBe(true)
    expect(useServerStatusStore().status).toBe('offline')
  })

  it('gives up on a body that stops arriving', async () => {
    const stalled = new Response(new ReadableStream(), { status: 200 })
    fetchMock.mockResolvedValue(stalled)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const result = getMe().catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS)
    expect(await result).toMatchObject({ status: 0 })
  })

  it.each([
    ['there is no answer', () => new Promise<Response>(() => undefined), { status: 0 }],
    ['the server answers', () => Promise.resolve(json(200, ME)), ME],
  ])('still settles when the session cannot be read and %s', async (_name, answer, outcome) => {
    fetchMock.mockImplementation(() => {
      // From here on the session is being renewed, and the renewal never ends.
      auth.getSession.mockImplementation(() => new Promise(() => undefined))
      return answer()
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const done = vi.fn()
    getMe().then(done, done)
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + SESSION_CHECK_MS)
    expect(done).toHaveBeenCalledWith(expect.objectContaining(outcome))
  })
})
