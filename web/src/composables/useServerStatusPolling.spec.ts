// Tests for health polling: interval while visible, pause when hidden, listeners removed on dispose.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'

const getHealth = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', () => ({ getHealth }))

import { POLL_INTERVAL_MS, useServerStatusPolling } from '@/composables/useServerStatusPolling'
import { useServerStatusStore } from '@/stores/serverStatus'

function setHidden(isHidden: boolean): void {
  Object.defineProperty(document, 'hidden', { value: isHidden, configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  getHealth.mockReset()
  getHealth.mockResolvedValue('online')
  setHidden(false)
})

afterEach(() => vi.useRealTimers())

describe('useServerStatusPolling', () => {
  it('checks immediately, then every 30 seconds', async () => {
    const scope = effectScope()
    scope.run(() => useServerStatusPolling())
    expect(getHealth).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    expect(getHealth).toHaveBeenCalledTimes(2)
    expect(useServerStatusStore().status).toBe('online')
    scope.stop()
  })

  it('stops polling while hidden and re-checks when visible again', async () => {
    const scope = effectScope()
    scope.run(() => useServerStatusPolling())
    setHidden(true)
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3)
    expect(getHealth).toHaveBeenCalledTimes(1)
    setHidden(false)
    expect(getHealth).toHaveBeenCalledTimes(2)
    scope.stop()
  })

  it('re-checks on online and focus, and goes offline on the offline event', async () => {
    const scope = effectScope()
    scope.run(() => useServerStatusPolling())
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('focus'))
    expect(getHealth).toHaveBeenCalledTimes(3)
    window.dispatchEvent(new Event('offline'))
    expect(useServerStatusStore().status).toBe('offline')
    scope.stop()
  })

  it('removes its timer and listeners when the scope is disposed', async () => {
    const scope = effectScope()
    scope.run(() => useServerStatusPolling())
    scope.stop()
    getHealth.mockClear()
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2)
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('focus'))
    setHidden(false)
    expect(getHealth).not.toHaveBeenCalled()
  })
})
