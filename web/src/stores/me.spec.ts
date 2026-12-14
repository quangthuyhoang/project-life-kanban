// Tests for the me store: a 404 becomes a "profile missing" error, not a sign-out.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const getMe = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', () => ({
  getMe,
  ApiError: class ApiError extends Error {
    readonly status: number
    readonly isSessionRejected: boolean
    constructor(status: number, message: string, _detail?: unknown, isSessionRejected = false) {
      super(message)
      this.status = status
      this.isSessionRejected = isSessionRejected
    }
  },
}))

import { ApiError } from '@/api/client'
import { useMeStore } from '@/stores/me'

beforeEach(() => setActivePinia(createPinia()))

describe('me store', () => {
  it('flags a missing profile on 404', async () => {
    getMe.mockRejectedValue(new ApiError(404, 'x'))
    const store = useMeStore()
    await store.load()
    expect(store.state).toMatchObject({ status: 'error', isProfileMissing: true })
  })

  it('treats other failures as retryable', async () => {
    getMe.mockRejectedValue(new ApiError(503, 'x'))
    const store = useMeStore()
    await store.load()
    expect(store.state).toMatchObject({ status: 'error', isProfileMissing: false })
  })

  it('flags a session the server rejected without treating it as a missing profile', async () => {
    getMe.mockRejectedValue(new ApiError(401, 'x', undefined, true))
    const store = useMeStore()
    await store.load()
    expect(store.state).toMatchObject({
      status: 'error',
      isProfileMissing: false,
      isSessionRejected: true,
    })
  })
})
