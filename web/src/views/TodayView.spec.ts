// Tests for TodayView: date heading, data states, list order, row contents and refreshing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { Session } from '@supabase/supabase-js'
import type { TodayCandidate } from '@/api/types'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ supabase: { rpc } }))
const getMe = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', () => ({
  getMe,
  ApiError: class ApiError extends Error {},
}))

import TodayView from '@/views/TodayView.vue'
import { RETRY_DELAYS_MS } from '@/composables/useRefreshOnResume'
import { useAuthStore } from '@/stores/auth'
import { NOW_INTERVAL_MS } from '@/composables/useNow'
import { useServerStatusStore } from '@/stores/serverStatus'

// 12:00 on Saturday December 26 in Chicago.
const NOON = new Date('2026-12-26T18:00:00Z')

function candidate(overrides: Partial<TodayCandidate>): TodayCandidate {
  return {
    card_id: 'c1',
    project_id: 'p1',
    project_name: 'Shop',
    title: 'Order boxes',
    column_id: 'col1',
    column_category: 'todo',
    due_at: null,
    start_at: null,
    critical: false,
    priority: 0,
    source: 'manual',
    rank: null,
    done_at: null,
    reasons: ['due'],
    ...overrides,
  }
}

let wrapper: VueWrapper | null = null

async function mountView(...items: TodayCandidate[]): Promise<VueWrapper> {
  rpc.mockResolvedValue({ data: items, error: null })
  wrapper = mount(TodayView)
  await flushPromises()
  return wrapper
}

function titles(view: VueWrapper): string[] {
  return view.findAll('ol > li [data-title]').map((title) => title.text())
}

function comeToForeground(): void {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(NOON)
  vi.clearAllMocks()
  setActivePinia(createPinia())
  getMe.mockResolvedValue({ timezone: 'America/Chicago' })
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('TodayView states', () => {
  it('shows a loading state before the list arrives', () => {
    rpc.mockReturnValue(new Promise(() => undefined))
    wrapper = mount(TodayView)
    expect(wrapper.get('[role="status"]').text()).toContain('Loading today')
  })

  it('shows an error with a working Retry', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
    wrapper = mount(TodayView)
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not load your Today list')
    rpc.mockResolvedValue({ data: [candidate({})], error: null })
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(titles(wrapper)).toEqual(['Order boxes'])
  })

  it('shows an empty state', async () => {
    const view = await mountView()
    expect(view.text()).toContain('Nothing for today')
    expect(view.find('ol').exists()).toBe(false)
  })

  it("heads the screen with today's date in the profile's timezone", async () => {
    vi.setSystemTime(new Date('2026-12-27T03:00:00Z'))
    const view = await mountView()
    expect(view.get('h1').text()).toBe('Today')
    expect(view.text()).toContain('Saturday, December 26')
  })

  it('says changes are paused while the server is offline', async () => {
    const view = await mountView()
    useServerStatusStore().report('offline')
    await flushPromises()
    expect(view.text()).toContain('Changes paused: the server is unreachable')
  })
})

describe('TodayView list', () => {
  it('lists items in the database order, with nothing that looks interactive', async () => {
    const view = await mountView(
      candidate({ card_id: 'b', title: 'Bravo' }),
      candidate({ card_id: 'c', title: 'Charlie', critical: true }),
      candidate({ card_id: 'a', title: 'Alpha' }),
    )
    expect(titles(view)).toEqual(['Bravo', 'Charlie', 'Alpha'])
    expect(view.find('button, a, [role="button"], [tabindex]').exists()).toBe(false)
  })

  it('shows the project name and badges, without a critical reason', async () => {
    const view = await mountView(
      candidate({ critical: true, priority: 3, due_at: '2026-12-24T18:00:00Z' }),
    )
    const row = view.get('li')
    expect(row.text()).toContain('Shop')
    expect(row.get('[data-badge="critical"]').text()).toBe('Critical')
    expect(row.get('[data-badge="priority"]').text()).toContain('priority')
    expect(row.get('[data-badge="due"]').text()).toContain('Overdue')
  })

  it.each([
    ['checked off today', { done_at: '2026-12-26T17:00:00Z' }],
    ['in a done column', { column_category: 'done' as const }],
  ])('strikes through and labels an item %s as Done', async (_, overrides) => {
    const view = await mountView(candidate({ due_at: '2026-12-20T18:00:00Z', ...overrides }))
    const row = view.get('li')
    expect(row.get('[data-title]').classes()).toContain('line-through')
    // Screen readers skip aria-hidden content, so the word has to survive without it.
    expect(row.element.closest('[aria-hidden="true"]')).toBeNull()
    const announced = document.createElement('div')
    announced.innerHTML = row.element.outerHTML
    announced.querySelectorAll('[aria-hidden="true"]').forEach((hidden) => hidden.remove())
    expect(announced.textContent).toContain('Done')
    expect(row.text()).not.toContain('Overdue')
  })

  it('does not label an open item as done', async () => {
    const view = await mountView(candidate({}))
    expect(view.text()).not.toContain('Done')
    expect(view.get('[data-title]').classes()).not.toContain('line-through')
  })

  it("shows a calendar card's start time in the profile's timezone", async () => {
    const view = await mountView(candidate({ source: 'gcal', start_at: '2026-12-26T21:30:00Z' }))
    expect(view.get('li time').text()).toBe('Starts 3:30 PM')
  })

  it('adds the date when a calendar card starts on another day', async () => {
    const view = await mountView(candidate({ source: 'gcal', start_at: '2026-12-28T21:30:00Z' }))
    expect(view.get('li time').text()).toBe('Starts Dec 28, 3:30 PM')
  })

  it('shows no start time for a calendar card that has none', async () => {
    const view = await mountView(candidate({ source: 'gcal', start_at: null }))
    expect(view.find('li time').exists()).toBe(false)
  })

  it('shows no start time for other cards', async () => {
    const view = await mountView(candidate({ start_at: '2026-12-26T21:30:00Z' }))
    expect(view.find('li time').exists()).toBe(false)
  })
})

describe('TodayView refreshing', () => {
  it('refreshes on foreground without blanking the list or announcing loading', async () => {
    const view = await mountView(candidate({}))
    const row = view.get('li').element
    rpc.mockReturnValue(new Promise(() => undefined))
    comeToForeground()
    await flushPromises()
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(view.find('[role="status"]').exists()).toBe(false)
    expect(view.get('li').element).toBe(row)
  })

  it('refreshes and moves the heading when the day changes in the foreground', async () => {
    vi.setSystemTime(new Date('2026-12-27T05:59:30Z'))
    const view = await mountView(candidate({}))
    rpc.mockClear()
    vi.advanceTimersByTime(NOW_INTERVAL_MS)
    await flushPromises()
    expect(view.text()).toContain('Sunday, December 27')
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it("replaces yesterday's list once the connection returns", async () => {
    vi.setSystemTime(new Date('2026-12-27T05:59:30Z'))
    const view = await mountView(candidate({ title: 'Yesterday' }))
    rpc.mockResolvedValue({ data: null, error: { message: 'offline' } })
    vi.advanceTimersByTime(NOW_INTERVAL_MS)
    await flushPromises()
    expect(titles(view)).toEqual(['Yesterday'])
    rpc.mockResolvedValue({ data: [candidate({ title: 'Today' })], error: null })
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(titles(view)).toEqual(['Today'])
  })

  it('does not refresh on a tick within the same day', async () => {
    await mountView(candidate({}))
    rpc.mockClear()
    vi.advanceTimersByTime(NOW_INTERVAL_MS)
    await flushPromises()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('loads again when the token is renewed', async () => {
    const auth = useAuthStore()
    const session = { access_token: 'old', user: { id: 'u1' } } as Session
    auth.session = session
    const view = await mountView(candidate({ title: 'Old' }))
    rpc.mockResolvedValue({ data: [candidate({ title: 'New' })], error: null })
    auth.session = { ...session, access_token: 'new' }
    await flushPromises()
    expect(titles(view)).toEqual(['New'])
  })

  it('tries a failed refresh again by itself', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOON)
    const view = await mountView(candidate({ title: 'Old' }))
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'down' } })
    rpc.mockResolvedValue({ data: [candidate({ title: 'New' })], error: null })
    comeToForeground()
    await flushPromises()
    expect(titles(view)).toEqual(['Old'])
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0] ?? 0)
    expect(titles(view)).toEqual(['New'])
  })

  it('stops refreshing once the screen is left', async () => {
    const view = await mountView(candidate({}))
    view.unmount()
    wrapper = null
    rpc.mockClear()
    comeToForeground()
    await flushPromises()
    expect(rpc).not.toHaveBeenCalled()
  })
})
