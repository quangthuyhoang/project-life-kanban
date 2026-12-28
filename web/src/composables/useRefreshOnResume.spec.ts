// Tests for useRefreshOnResume: refreshing on foreground, reconnect and a renewed token, trying a
// failed refresh again, and cleaning up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { effectScope, type EffectScope } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { Session } from '@supabase/supabase-js'

const getSession = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession } } }))

import { expectReconnect } from '@/lib/realtime'
import {
  BACKGROUND_DELAYS_MS,
  RETRY_DELAYS_MS,
  RENEWAL_WAIT_MS,
  TOKEN_LOAD_INTERVAL_MS,
  useRefreshOnResume,
} from '@/composables/useRefreshOnResume'
import { useAuthStore } from '@/stores/auth'

const [FIRST_DELAY, SECOND_DELAY] = [RETRY_DELAYS_MS[0] ?? 0, RETRY_DELAYS_MS[1] ?? 0]

let scope: EffectScope
let refresh = vi.fn<() => Promise<boolean>>()

const sessionOf = (userId: string, token: string): Session =>
  ({ access_token: token, user: { id: userId } }) as Session

async function setSession(session: Session | null): Promise<void> {
  useAuthStore().session = session
  await flushPromises()
}

async function setHidden(isHidden: boolean): Promise<void> {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(isHidden)
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
}

async function reconnect(): Promise<void> {
  window.dispatchEvent(new Event('online'))
  await flushPromises()
}

async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
}

/** The next read of the session stays open until the returned function is called. */
function holdSession(): () => Promise<void> {
  let release: () => void = () => undefined
  getSession.mockReturnValueOnce(
    new Promise((resolve) => (release = () => resolve({ data: { session: null }, error: null }))),
  )
  return async () => {
    release()
    await flushPromises()
  }
}

beforeEach(async () => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  getSession.mockReset()
  getSession.mockResolvedValue({ data: { session: null }, error: null })
  await setSession(sessionOf('u1', 'token-1'))
  refresh = vi.fn<() => Promise<boolean>>().mockResolvedValue(true)
  scope = effectScope()
  scope.run(() => useRefreshOnResume(refresh))
})

afterEach(() => {
  scope.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useRefreshOnResume', () => {
  it('refreshes each time the page comes back to the foreground, not when it is hidden', async () => {
    expect(refresh).not.toHaveBeenCalled()
    await setHidden(true)
    expect(refresh).not.toHaveBeenCalled()
    await setHidden(false)
    await setHidden(true)
    await setHidden(false)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('refreshes when the connection returns, unless the page is hidden', async () => {
    await reconnect()
    expect(refresh).toHaveBeenCalledTimes(1)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await reconnect()
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('stops listening when the scope is disposed', async () => {
    scope.stop()
    await setHidden(false)
    await reconnect()
    await setSession(sessionOf('u1', 'token-2'))
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('useRefreshOnResume and the access token', () => {
  it("refreshes when the same user's token is renewed, not when it is merely repeated", async () => {
    await setSession(sessionOf('u1', 'token-1'))
    expect(refresh).not.toHaveBeenCalled()
    await setSession(sessionOf('u1', 'token-2'))
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('leaves a change of user alone', async () => {
    await setSession(sessionOf('u2', 'token-2'))
    await setSession(null)
    await setSession(sessionOf('u1', 'token-3'))
    expect(refresh).not.toHaveBeenCalled()
  })

  it('stays quiet while the page is hidden', async () => {
    await setHidden(true)
    await setSession(sessionOf('u1', 'token-2'))
    await reconnect()
    expect(refresh).not.toHaveBeenCalled()
    // Not even a read of the session, which could go to the network to renew it.
    expect(getSession).not.toHaveBeenCalled()
  })

  it('loads once when coming back to the foreground also renews the token', async () => {
    const release = holdSession()
    await setHidden(false)
    expect(refresh).not.toHaveBeenCalled()
    await setSession(sessionOf('u1', 'token-2'))
    await release()
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('does not load if the user changed, or the screen was left, while renewing', async () => {
    let release = holdSession()
    await reconnect()
    await setSession(sessionOf('u2', 'token-2'))
    await release()
    release = holdSession()
    await reconnect()
    scope.stop()
    await release()
    expect(refresh).not.toHaveBeenCalled()
  })

  it('still loads when the session cannot be read', async () => {
    getSession.mockRejectedValue(new Error('storage'))
    await reconnect()
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})

describe('useRefreshOnResume and repeated renewals', () => {
  let renewals = 0

  /** A new token each time, up to a limit so that a loop fails the test instead of hanging it. */
  function renew(): void {
    if (renewals < 50) useAuthStore().session = sessionOf('u1', `renewed-${++renewals}`)
  }

  beforeEach(() => {
    renewals = 0
  })

  it.each([true, false])(
    'stays bounded when every session read and load renews the token (load ok: %s)',
    async (isFresh) => {
      getSession.mockImplementation(() => {
        renew()
        return Promise.resolve({ data: { session: null }, error: null })
      })
      refresh.mockImplementation(() => {
        renew()
        return Promise.resolve(isFresh)
      })
      await reconnect()
      await pass(TOKEN_LOAD_INTERVAL_MS - 1)
      // The first load, and the two retries when it fails.
      expect(refresh).toHaveBeenCalledTimes(isFresh ? 1 : 3)
    },
  )

  it('loads for a renewal from elsewhere at most once per interval', async () => {
    await setSession(sessionOf('u1', 'token-2'))
    await pass(TOKEN_LOAD_INTERVAL_MS - 1)
    await setSession(sessionOf('u1', 'token-3'))
    expect(refresh).toHaveBeenCalledTimes(1)
    await pass(1)
    await setSession(sessionOf('u1', 'token-4'))
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('does not count a renewal it sat out while hidden', async () => {
    await setHidden(true)
    await setSession(sessionOf('u1', 'token-2'))
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    await setSession(sessionOf('u1', 'token-3'))
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('loads again when the token is renewed after a load has failed', async () => {
    refresh.mockResolvedValueOnce(false)
    await reconnect()
    await setSession(sessionOf('u1', 'token-2'))
    expect(refresh).toHaveBeenCalledTimes(2)
    // It succeeded, so the failed one's retries are dropped.
    await pass(TOKEN_LOAD_INTERVAL_MS)
    expect(refresh).toHaveBeenCalledTimes(2)
  })
})

describe('useRefreshOnResume after a failed refresh', () => {
  beforeEach(() => {
    refresh.mockResolvedValue(false)
  })

  it('tries again after each delay, then gives up', async () => {
    await reconnect()
    await pass(FIRST_DELAY - 1)
    expect(refresh).toHaveBeenCalledTimes(1)
    await pass(1)
    expect(refresh).toHaveBeenCalledTimes(2)
    await pass(SECOND_DELAY)
    expect(refresh).toHaveBeenCalledTimes(3)
    await pass(10 * SECOND_DELAY)
    expect(refresh).toHaveBeenCalledTimes(3)
  })

  it('stops trying once one succeeds', async () => {
    refresh.mockResolvedValueOnce(false).mockResolvedValue(true)
    await reconnect()
    await pass(FIRST_DELAY + SECOND_DELAY)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('starts over on a new trigger instead of adding to the retries', async () => {
    await reconnect()
    await pass(FIRST_DELAY - 1)
    await reconnect()
    await pass(1)
    expect(refresh).toHaveBeenCalledTimes(2)
    await pass(FIRST_DELAY + SECOND_DELAY)
    expect(refresh).toHaveBeenCalledTimes(4)
  })

  it('does not try while the page is hidden, or after the screen is left', async () => {
    await reconnect()
    await setHidden(true)
    await pass(FIRST_DELAY + SECOND_DELAY)
    expect(refresh).toHaveBeenCalledTimes(1)
    await setHidden(false)
    scope.stop()
    await pass(FIRST_DELAY + SECOND_DELAY)
    expect(refresh).toHaveBeenCalledTimes(2)
  })
})

describe('useRefreshOnResume and a renewal that gets no answer', () => {
  it('loads anyway once it has waited long enough', async () => {
    holdSession()
    await reconnect()
    await pass(RENEWAL_WAIT_MS - 1)
    expect(refresh).not.toHaveBeenCalled()
    await pass(1)
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})

describe('keeping at it', () => {
  let resume: ReturnType<typeof useRefreshOnResume>

  function start(keepTrying = true): void {
    scope.stop()
    scope = effectScope()
    scope.run(() => (resume = useRefreshOnResume(refresh, { keepTrying })))
    refresh.mockResolvedValue(false)
  }

  async function exhaust(): Promise<void> {
    await reconnect()
    await pass(FIRST_DELAY)
    await pass(SECOND_DELAY)
  }

  it('says when it gave up, only after both retries', async () => {
    start()
    await reconnect()
    await pass(FIRST_DELAY)
    expect(resume.gaveUpAt.value).toBeNull()
    await pass(SECOND_DELAY)
    expect(resume.gaveUpAt.value).toBe(Date.now())
  })

  it('goes on further and further apart, the last wait repeating', async () => {
    start()
    await exhaust()
    const gaveUp = resume.gaveUpAt.value
    let calls = refresh.mock.calls.length
    const last = BACKGROUND_DELAYS_MS.at(-1) ?? 0
    for (const delay of [...BACKGROUND_DELAYS_MS, last, last]) {
      await pass(delay - 1)
      expect(refresh).toHaveBeenCalledTimes(calls)
      await pass(1)
      expect(refresh).toHaveBeenCalledTimes((calls += 1))
    }
    expect(resume.gaveUpAt.value).toBe(gaveUp)
  })

  it('stops, and takes it back, once a load succeeds', async () => {
    start()
    await exhaust()
    refresh.mockResolvedValue(true)
    await pass(BACKGROUND_DELAYS_MS[0] ?? 0)
    expect(resume.gaveUpAt.value).toBeNull()
    refresh.mockClear()
    await pass(1_000_000)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('does not try while the page is hidden', async () => {
    start()
    await exhaust()
    refresh.mockClear()
    await setHidden(true)
    await pass(1_000_000)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('does not go on unless asked to', async () => {
    start(false)
    await exhaust()
    refresh.mockClear()
    await pass(1_000_000)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('retries a failed reload, and frequent reloads do not restart the waits', async () => {
    start()
    for (let at = 0; at < FIRST_DELAY + SECOND_DELAY; at += 5_000) {
      await resume.reload()
      await pass(5_000)
    }
    expect(resume.gaveUpAt.value).not.toBeNull()
  })

  it('takes it back when a reload succeeds, and drops the retries', async () => {
    start()
    await exhaust()
    refresh.mockResolvedValue(true)
    await resume.reload()
    expect(resume.gaveUpAt.value).toBeNull()
    refresh.mockClear()
    await pass(1_000_000)
    expect(refresh).not.toHaveBeenCalled()
  })

  it('loads once a reconnecting channel is live, not before', async () => {
    const channel = expectReconnect()
    await reconnect()
    await pass(10)
    expect(refresh).not.toHaveBeenCalled()
    channel.arrived()
    await pass(1)
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})
