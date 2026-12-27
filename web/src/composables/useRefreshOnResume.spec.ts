// Tests for useRefreshOnResume: refreshing on foreground, reconnect and a renewed token, trying a
// failed refresh again, and cleaning up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { effectScope, type EffectScope } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { Session } from '@supabase/supabase-js'

const getSession = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ supabase: { auth: { getSession } } }))

import { RETRY_DELAYS_MS, useRefreshOnResume } from '@/composables/useRefreshOnResume'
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
