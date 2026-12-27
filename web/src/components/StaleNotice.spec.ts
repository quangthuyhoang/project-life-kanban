// Tests for StaleNotice: when it shows, what it says, and that a later load removes it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import StaleNotice from '@/components/StaleNotice.vue'

const NOON = new Date('2026-12-26T12:00:00Z')

function show(props: { gaveUpAt?: number | null; loadedAt?: Date | null; isPaused?: boolean }) {
  return mount(StaleNotice, {
    props: {
      gaveUpAt: NOON.getTime(),
      loadedAt: new Date('2026-12-26T11:00:00Z'),
      isPaused: false,
      timeZone: 'UTC',
      ...props,
    },
  })
}

beforeEach(() => vi.useFakeTimers({ now: NOON }))
afterEach(() => vi.useRealTimers())

describe('StaleNotice', () => {
  it('says since when the screen has been out of date', () => {
    expect(show({}).text()).toBe('Could not refresh. Last updated 11:00 AM.')
  })

  it('adds only the time where "Changes paused" has said why', () => {
    expect(show({ isPaused: true }).text()).toBe('Last updated 11:00 AM.')
  })

  it('is absent while refreshing works, and without a good load', () => {
    expect(show({ gaveUpAt: null }).text()).toBe('')
    expect(show({ loadedAt: null }).text()).toBe('')
  })

  it('goes after a good load, from whatever started it', async () => {
    const line = show({})
    await line.setProps({ loadedAt: new Date(NOON.getTime() + 1) })
    expect(line.text()).toBe('')
  })
})
