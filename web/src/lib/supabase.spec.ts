// Tests for the Supabase client's own limit: an unanswered read is cancelled, not just abandoned.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LIST_TIMEOUT_MS } from '@/lib/timeout'

vi.mock('@/config', () => ({
  config: { supabaseUrl: 'http://supabase.test', supabasePublishableKey: 'key' },
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('supabase client', () => {
  it('reads past the HTTP cache, and cancels a read that is never answered', async () => {
    vi.useFakeTimers()
    const signals: AbortSignal[] = []
    const caching: (RequestCache | undefined)[] = []
    vi.stubGlobal('fetch', (_: unknown, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        caching.push(init?.cache)
        const signal = init?.signal
        if (!signal) return
        signals.push(signal)
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      })
    })
    const { supabase } = await import('@/lib/supabase')
    let ended = false
    supabase
      .from('cards')
      .select('id')
      .then(() => (ended = true))
    await vi.advanceTimersByTimeAsync(LIST_TIMEOUT_MS - 1)
    expect(signals.map((signal) => signal.aborted)).toEqual([false])
    await vi.advanceTimersByTimeAsync(1)
    expect(signals.map((signal) => signal.aborted)).toEqual([true])
    expect(caching).toEqual(['no-store'])
    // Not retried: that would be another request nobody is waiting for.
    expect(ended).toBe(true)
  })
})
