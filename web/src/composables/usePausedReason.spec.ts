// Tests for usePausedReason: follows the server status store.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/client', () => ({ getHealth: vi.fn() }))

import { usePausedReason } from '@/composables/usePausedReason'
import { useServerStatusStore } from '@/stores/serverStatus'

beforeEach(() => setActivePinia(createPinia()))

describe('usePausedReason', () => {
  it('is null until there is a problem, then gives the reason', () => {
    const reason = usePausedReason()
    expect(reason.value).toBeNull()
    useServerStatusStore().report('offline')
    expect(reason.value).toBe('the server is unreachable')
    useServerStatusStore().report('online')
    expect(reason.value).toBeNull()
  })
})
