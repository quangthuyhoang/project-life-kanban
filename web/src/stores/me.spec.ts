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

  it('keeps a held profile visible while refreshing, and if the refresh fails', async () => {
    getMe.mockResolvedValueOnce({ display_name: 'Ann' })
    const store = useMeStore()
    await store.load()
    let fail: (error: Error) => void = () => undefined
    getMe.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)))
    const refresh = store.load()
    expect(store.state).toMatchObject({ status: 'ready', data: { display_name: 'Ann' } })
    fail(new ApiError(503, 'x'))
    await refresh
    expect(store.state).toMatchObject({ status: 'ready', data: { display_name: 'Ann' } })
  })

  it('does not start a second load while one is running, on first load or refresh', async () => {
    getMe.mockReset()
    getMe.mockResolvedValue({ display_name: 'Ann' })
    const store = useMeStore()
    await Promise.all([store.load(), store.load()])
    expect(getMe).toHaveBeenCalledTimes(1)
    await Promise.all([store.load(), store.load()])
    expect(getMe).toHaveBeenCalledTimes(2)
    await store.load()
    expect(getMe).toHaveBeenCalledTimes(3)
  })
})
