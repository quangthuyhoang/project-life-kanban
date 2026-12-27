// Tests for useRefreshOnResume: refreshing on foreground and reconnect, and cleaning up.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { useRefreshOnResume } from '@/composables/useRefreshOnResume'

function setHidden(isHidden: boolean): void {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(isHidden)
  document.dispatchEvent(new Event('visibilitychange'))
}

function start() {
  const refresh = vi.fn()
  const scope = effectScope()
  scope.run(() => useRefreshOnResume(refresh))
  return { scope, refresh }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useRefreshOnResume', () => {
  it('refreshes each time the page comes back to the foreground, not when it is hidden', () => {
    const { scope, refresh } = start()
    expect(refresh).not.toHaveBeenCalled()
    setHidden(true)
    expect(refresh).not.toHaveBeenCalled()
    setHidden(false)
    setHidden(true)
    setHidden(false)
    expect(refresh).toHaveBeenCalledTimes(2)
    scope.stop()
  })

  it('refreshes when the connection returns, unless the page is hidden', () => {
    const { scope, refresh } = start()
    const isHidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    window.dispatchEvent(new Event('online'))
    expect(refresh).toHaveBeenCalledTimes(1)
    isHidden.mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    expect(refresh).toHaveBeenCalledTimes(1)
    scope.stop()
  })

  it('stops listening when the scope is disposed', () => {
    const { scope, refresh } = start()
    scope.stop()
    setHidden(false)
    window.dispatchEvent(new Event('online'))
    expect(refresh).not.toHaveBeenCalled()
  })
})
