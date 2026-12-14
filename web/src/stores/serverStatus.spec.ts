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

  it('records when the status was last updated', () => {
    const store = useServerStatusStore()
    expect(store.lastCheckedAt).toBeNull()
    store.report('online')
    expect(store.lastCheckedAt).toBeInstanceOf(Date)
  })
})
