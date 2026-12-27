// Tests for "Pin to Today" / "Unpin from Today": which one is offered, and what a failure shows.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ supabase: { rpc, from: db.from } }))
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  getMe: vi.fn(),
  pinToday: vi.fn(),
  unpinToday: vi.fn(),
}))

import { ApiError, getMe, pinToday, unpinToday } from '@/api/client'
import TodayPinButton from '@/components/TodayPinButton.vue'
import { useFailuresStore } from '@/stores/failures'
import { useMeStore } from '@/stores/me'

enableAutoUnmount(afterEach)

const DAY = '2026-12-26'
const pin = (day: string, done_at: string | null = null) => ({ card_id: 'a', day, done_at })

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-26T18:00:00Z'))
  setActivePinia(createPinia())
  vi.resetAllMocks()
  db.reset()
  rpc.mockResolvedValue({ data: [], error: null })
  vi.mocked(getMe).mockResolvedValue({ timezone: 'America/Chicago' } as never)
  await useMeStore().load()
})
afterEach(() => vi.useRealTimers())

async function mountButton(pausedReason: string | null = null): Promise<VueWrapper> {
  const view = mount(TodayPinButton, {
    props: { cardId: 'a', projectId: 'p1', title: 'Order boxes', pausedReason },
  })
  await flushPromises()
  return view
}

describe('TodayPinButton', () => {
  it.each([
    ['no pin', [], 'Pin to Today'],
    ['a pin for today', [pin(DAY)], 'Unpin from Today'],
    ['a checked-off pin for today', [pin(DAY, 'x')], 'Unpin from Today'],
    ['an unfinished pin from before', [pin('2026-12-20')], 'Unpin from Today'],
    ['a finished pin from before', [pin('2026-12-20', 'x')], 'Pin to Today'],
    ['a pin for tomorrow', [pin('2026-12-27')], 'Pin to Today'],
  ])('with %s offers %s', async (_, pins, label) => {
    db.tables.today_items = pins
    expect((await mountButton()).get('button').text()).toBe(label)
  })

  it.each([
    ['that started yesterday in the profile timezone', '2026-12-26T05:59:00Z', 'Pin to Today'],
    ['that starts today', '2026-12-26T06:00:00Z', 'Unpin from Today'],
  ])('with an unfinished pin from before, for an event %s', async (_, eventStartAt, label) => {
    db.tables.today_items = [pin('2026-12-20')]
    const props = { cardId: 'a', projectId: 'p1', title: 'Fair', eventStartAt, pausedReason: null }
    const view = mount(TodayPinButton, { props })
    await flushPromises()
    expect(view.get('button').text()).toBe(label)
  })

  it('pins, shows Unpin at once, and unpins', async () => {
    vi.mocked(pinToday).mockResolvedValue({ card_id: 'a', day: DAY, rank: 1, done_at: null })
    const view = await mountButton()
    await view.get('button').trigger('click')
    expect(view.get('button').text()).toBe('Unpin from Today')
    await flushPromises()
    expect(pinToday).toHaveBeenCalledWith({ card_id: 'a', day: DAY })
    await view.get('button').trigger('click')
    await flushPromises()
    expect(unpinToday).toHaveBeenCalledWith(DAY, 'a')
  })

  it('goes back and says why when it fails', async () => {
    vi.mocked(pinToday).mockRejectedValue(new ApiError(503, 'down'))
    const view = await mountButton()
    await view.get('button').trigger('click')
    await flushPromises()
    expect(view.get('button').text()).toBe('Pin to Today')
    expect(view.get('[role="alert"]').text()).toContain('“Order boxes” was not pinned')
    // Said here, so the app does not say it again.
    expect(useFailuresStore().list).toEqual([])
  })

  it('leaves a failure to the app when the button has gone by then', async () => {
    let fail: (error: unknown) => void = () => undefined
    vi.mocked(pinToday).mockReturnValue(new Promise((_, reject) => (fail = reject)))
    const view = await mountButton()
    await view.get('button').trigger('click')
    await flushPromises()
    view.unmount()
    fail(new ApiError(503, 'down'))
    await flushPromises()
    expect(useFailuresStore().list).toMatchObject([
      { kind: 'pin', projectId: 'p1', cardId: 'a', isPinned: true },
    ])
  })

  it('says nothing of a click that a newer one replaced', async () => {
    let fail: (error: unknown) => void = () => undefined
    vi.mocked(pinToday).mockReturnValue(new Promise((_, reject) => (fail = reject)))
    // Still on its way, so that its success can't be what clears the list.
    vi.mocked(unpinToday).mockReturnValue(new Promise(() => undefined))
    const view = await mountButton()
    await view.get('button').trigger('click')
    await view.get('button').trigger('click')
    await flushPromises()
    view.unmount()
    fail(new ApiError(503, 'down'))
    await flushPromises()
    expect(unpinToday).toHaveBeenCalled()
    expect(useFailuresStore().list).toEqual([])
  })

  it('is off while changes are paused, and says why', async () => {
    const view = await mountButton('the server is unreachable')
    expect(view.get('button').attributes('disabled')).toBeDefined()
    expect(view.text()).toContain('Changes paused: the server is unreachable.')
  })

  it('is left out when the pins cannot be read', async () => {
    db.intercept = () => Promise.resolve({ data: null, error: new Error('down'), count: null })
    expect((await mountButton()).find('button').exists()).toBe(false)
  })
})
