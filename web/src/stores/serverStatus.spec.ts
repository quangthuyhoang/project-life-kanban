// Tests for the server status store: newest /health result wins, and checks are timestamped.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const getHealth = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', () => ({ getHealth }))

import { useServerStatusStore } from '@/stores/serverStatus'

beforeEach(() => {
  setActivePinia(createPinia())
  getHealth.mockReset()
})

describe('serverStatus store', () => {
  it('ignores an older check that finishes after a newer one', async () => {
    let resolveSlow: (value: string) => void = () => undefined
    getHealth.mockReturnValueOnce(new Promise((resolve) => (resolveSlow = resolve)))
    getHealth.mockResolvedValueOnce('online')
    const store = useServerStatusStore()
    const slow = store.check()
    await store.check()
    resolveSlow('offline')
    await slow
    expect(store.status).toBe('online')
  })

  it('keeps a rejected session degraded through a /health 200 until a call succeeds', async () => {
    getHealth.mockResolvedValue('online')
    const store = useServerStatusStore()
    store.setSessionRejected(true)
    await store.check()
    expect(store.status).toBe('online')
    expect(store.effectiveStatus).toBe('degraded')
    store.setSessionRejected(false)
    expect(store.effectiveStatus).toBe('online')
  })

  it('stays degraded when the first /health finishes after the rejection', async () => {
    let resolveHealth: (value: string) => void = () => undefined
    getHealth.mockReturnValueOnce(new Promise((resolve) => (resolveHealth = resolve)))
    const store = useServerStatusStore()
    const pending = store.check()
    store.setSessionRejected(true)
    resolveHealth('online')
    await pending
    expect(store.effectiveStatus).toBe('degraded')
  })

  it('shows offline over a rejected session', () => {
    const store = useServerStatusStore()
    store.setSessionRejected(true)
    store.report('offline')
    expect(store.effectiveStatus).toBe('offline')
    expect(store.isSessionRejected).toBe(true)
  })

  it('records when the status was last updated', () => {
    const store = useServerStatusStore()
    expect(store.lastCheckedAt).toBeNull()
    store.report('online')
    expect(store.lastCheckedAt).toBeInstanceOf(Date)
  })
})
