// Tests for useRefreshOnVisible: refreshing on foreground, ignoring backgrounding, cleaning up.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { useRefreshOnVisible } from '@/composables/useRefreshOnVisible'

function setHidden(isHidden: boolean): void {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(isHidden)
  document.dispatchEvent(new Event('visibilitychange'))
}

function start() {
  const refresh = vi.fn()
  const scope = effectScope()
  scope.run(() => useRefreshOnVisible(refresh))
  return { scope, refresh }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useRefreshOnVisible', () => {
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

  it('stops listening when the scope is disposed', () => {
    const { scope, refresh } = start()
    scope.stop()
    setHidden(false)
    expect(refresh).not.toHaveBeenCalled()
  })
})
