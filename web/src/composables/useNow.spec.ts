// Tests for useNow: ticking, catching up when the page is shown again, and cleaning up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { NOW_INTERVAL_MS, useNow } from '@/composables/useNow'

const START = new Date('2026-12-26T18:00:00Z')
const HOUR_MS = 3_600_000

function setHidden(isHidden: boolean): void {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(isHidden)
  document.dispatchEvent(new Event('visibilitychange'))
}

function start() {
  const scope = effectScope()
  const now = scope.run(useNow)
  if (!now) throw new Error('scope did not run')
  return { scope, now }
}

const elapsed = (now: Date): number => now.getTime() - START.getTime()

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useNow', () => {
  it('starts at the current time and ticks every minute', () => {
    const { scope, now } = start()
    expect(elapsed(now.value)).toBe(0)
    vi.advanceTimersByTime(NOW_INTERVAL_MS)
    expect(elapsed(now.value)).toBe(NOW_INTERVAL_MS)
    vi.advanceTimersByTime(NOW_INTERVAL_MS)
    expect(elapsed(now.value)).toBe(2 * NOW_INTERVAL_MS)
    scope.stop()
  })

  it('pauses while hidden and catches up as soon as the page is visible', () => {
    const { scope, now } = start()
    setHidden(true)
    expect(vi.getTimerCount()).toBe(0)
    vi.setSystemTime(START.getTime() + HOUR_MS)
    expect(elapsed(now.value)).toBe(0)
    setHidden(false)
    expect(elapsed(now.value)).toBe(HOUR_MS)
    vi.advanceTimersByTime(NOW_INTERVAL_MS)
    expect(elapsed(now.value)).toBe(HOUR_MS + NOW_INTERVAL_MS)
    scope.stop()
  })

  it('removes its timer and listener when the scope is disposed', () => {
    const { scope, now } = start()
    scope.stop()
    expect(vi.getTimerCount()).toBe(0)
    vi.setSystemTime(START.getTime() + HOUR_MS)
    setHidden(false)
    expect(elapsed(now.value)).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
