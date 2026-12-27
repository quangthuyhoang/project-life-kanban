// Tests for useTimezone: the profile's zone, with the browser's as the fallback.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const getMe = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', () => ({ getMe, ApiError: class ApiError extends Error {} }))

import { useTimezone } from '@/composables/useTimezone'
import { browserTimeZone } from '@/lib/dates'
import { useMeStore } from '@/stores/me'

// Never the machine's own zone, so a fallback can't pass for the profile's value.
const PROFILE_ZONE = browserTimeZone() === 'Asia/Tokyo' ? 'Europe/Paris' : 'Asia/Tokyo'

beforeEach(() => setActivePinia(createPinia()))

describe('useTimezone', () => {
  it('uses the browser zone until the profile is loaded, then the profile zone', async () => {
    getMe.mockResolvedValue({ timezone: PROFILE_ZONE })
    const timezone = useTimezone()
    expect(timezone.value).toBe(browserTimeZone())
    await useMeStore().load()
    expect(timezone.value).toBe(PROFILE_ZONE)
  })

  it('uses the browser zone when the profile zone is not valid', async () => {
    getMe.mockResolvedValue({ timezone: 'Mars/Olympus' })
    await useMeStore().load()
    expect(useTimezone().value).toBe(browserTimeZone())
  })

  it('uses the browser zone when the profile fails to load', async () => {
    getMe.mockRejectedValue(new Error('down'))
    await useMeStore().load()
    expect(useTimezone().value).toBe(browserTimeZone())
  })
})
