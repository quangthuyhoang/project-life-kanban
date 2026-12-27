// Tests for TodayView with its real router, stores, rows and card sheet: states, list, refreshing,
// reordering, the message with Undo, progress and the sheet. Supabase and the API are faked.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'
import { VueDraggable } from 'vue-draggable-plus'
import type { Session } from '@supabase/supabase-js'
import type { TodayCandidate } from '@/api/types'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
const rpc = vi.hoisted(() => vi.fn())
const rt = await vi.hoisted(async () =>
  (await import('@/lib/realtime.fixtures')).createFakeRealtime(),
)
vi.mock('@/lib/supabase', () => ({ supabase: { ...rt, rpc, from: db.from } }))
const getMe = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  getMe,
  pinToday: vi.fn(),
  unpinToday: vi.fn(),
  finishToday: vi.fn(),
  moveToTomorrow: vi.fn(),
  updateCard: vi.fn(),
  getHealth: vi.fn(),
}))

import {
  ApiError,
  finishToday,
  moveToTomorrow,
  pinToday,
  unpinToday,
  updateCard,
} from '@/api/client'
import {
  CARD_ID,
  makeColumn,
  makeFullCard,
  makeMember,
  makeProject,
  PROJECT_ID,
} from '@/stores/board.fixtures'
import { candidate } from '@/stores/today.fixtures'
import TodayView from '@/views/TodayView.vue'
import { RETRY_DELAYS_MS } from '@/composables/useRefreshOnResume'
import { useAuthStore } from '@/stores/auth'
import { useFailuresStore } from '@/stores/failures'
import { useTodayStore } from '@/stores/today'
import { NOW_INTERVAL_MS } from '@/composables/useNow'
import { useServerStatusStore } from '@/stores/serverStatus'

// 12:00 on Saturday December 26 in Chicago.
const NOON = new Date('2026-12-26T18:00:00Z')

let wrapper: VueWrapper | null = null

let router: Router
let progress: unknown = []

/** What both functions answer; progress comes from `progress`. */
function serves(...items: TodayCandidate[]): void {
  rpc.mockImplementation((name: string) =>
    Promise.resolve({ data: name === 'today_candidates' ? items : progress, error: null }),
  )
}

const listLoads = (): number =>
  rpc.mock.calls.filter(([name]) => name === 'today_candidates').length

async function visit(path = '/today'): Promise<VueWrapper> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/today', component: TodayView },
      { path: '/elsewhere', component: { render: () => h('p') } },
    ],
  })
  await router.push(path)
  wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
    global: { plugins: [router] },
    attachTo: document.body,
  })
  return wrapper
}

async function mountView(...items: TodayCandidate[]): Promise<VueWrapper> {
  serves(...items)
  const view = await visit()
  await flushPromises()
  return view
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
  db.reset()
  rt.reset()
  progress = []
  getMe.mockResolvedValue({ timezone: 'America/Chicago' })
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('TodayView states', () => {
  it('shows a loading state before the list arrives', async () => {
    rpc.mockReturnValue(new Promise(() => undefined))
    wrapper = await visit()
    expect(wrapper.text()).toContain('Loading today')
  })

  it('shows an error with a working Retry', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
    wrapper = await visit()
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
  it('lists items in the database order', async () => {
    const view = await mountView(
      candidate({ card_id: 'b', title: 'Bravo' }),
      candidate({ card_id: 'c', title: 'Charlie', critical: true }),
      candidate({ card_id: 'a', title: 'Alpha' }),
    )
    expect(titles(view)).toEqual(['Bravo', 'Charlie', 'Alpha'])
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
    expect(view.find('[data-done]').exists()).toBe(false)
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
    expect(listLoads()).toBe(2)
    expect(view.text()).not.toContain('Loading')
    expect(view.get('li').element).toBe(row)
  })

  it('refreshes and moves the heading when the day changes in the foreground', async () => {
    vi.setSystemTime(new Date('2026-12-27T05:59:30Z'))
    const view = await mountView(candidate({}))
    rpc.mockClear()
    vi.advanceTimersByTime(NOW_INTERVAL_MS)
    await flushPromises()
    expect(view.text()).toContain('Sunday, December 27')
    expect(listLoads()).toBe(1)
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
    rpc.mockImplementation(() => Promise.resolve({ data: null, error: { message: 'down' } }))
    comeToForeground()
    await flushPromises()
    expect(titles(view)).toEqual(['Old'])
    serves(candidate({ title: 'New' }))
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

const three = [
  candidate({ card_id: 'a', title: 'Alpha' }),
  candidate({ card_id: 'b', title: 'Bravo' }),
  candidate({ card_id: 'c', title: 'Charlie' }),
]
const announced = (view: VueWrapper): string =>
  view
    .findAll('[role="status"]')
    .map((region) => region.text())
    .join('|')
const press = (view: VueWrapper, selector: string, detail = 1): void => {
  // Vue ignores an event stamped in the millisecond its listener was attached (see TodayItem.spec).
  vi.setSystemTime(Date.now() + 5)
  view.get(selector).element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
}

async function openMenu(view: VueWrapper, cardId: string): Promise<void> {
  press(view, `[data-card-id="${cardId}"] [data-menu]`)
  await flushPromises()
}

describe('TodayView reordering', () => {
  beforeEach(() => {
    vi.mocked(pinToday).mockReturnValue(new Promise(() => undefined))
  })

  it('moves a row with the menu, announces it and keeps the focus on the button', async () => {
    const view = await mountView(...three)
    await openMenu(view, 'c')
    const up = '[data-card-id="c"] [data-move="up"]'
    view.get<HTMLElement>(up).element.focus()
    press(view, up)
    await flushPromises()
    expect(titles(view)).toEqual(['Alpha', 'Charlie', 'Bravo'])
    expect(announced(view)).toContain('“Charlie” moved to position 2 of 3.')
    expect(document.activeElement).toBe(view.get(up).element)

    // At the top that button is off, so the focus goes to the other one.
    press(view, up)
    await flushPromises()
    expect(titles(view)).toEqual(['Charlie', 'Alpha', 'Bravo'])
    expect(document.activeElement).toBe(view.get('[data-card-id="c"] [data-move="down"]').element)
  })

  it('takes a dropped order, holding the list still while a row is in the air', async () => {
    const view = await mountView(...three)
    const list = view.getComponent(VueDraggable)
    const item = view.get('[data-card-id="c"]').element
    item.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
    list.vm.$emit('choose', { item })
    list.vm.$emit('start', { item })
    serves(candidate({ card_id: 'z', title: 'Arrived meanwhile' }), ...three)
    comeToForeground()
    await flushPromises()
    expect(titles(view)).toEqual(['Alpha', 'Bravo', 'Charlie'])

    list.vm.$emit('unchoose', { item })
    list.vm.$emit('update:modelValue', [three[2], three[0], three[1]])
    await flushPromises()
    expect(titles(view).indexOf('Charlie')).toBeLessThan(titles(view).indexOf('Alpha'))
    // Dropped above Alpha, so the card that arrived above Alpha stays at the top.
    expect(titles(view)).toEqual(['Arrived meanwhile', 'Charlie', 'Alpha', 'Bravo'])
    expect(announced(view)).toContain('“Charlie” moved to position 2 of 4.')
    expect(pinToday).toHaveBeenCalledWith({ card_id: 'z', day: '2026-12-26', rank: 1000 })
  })

  it('saves nothing for an update from the library when no drag started', async () => {
    const view = await mountView(...three)
    const list = view.getComponent(VueDraggable)
    const item = view.get('[data-card-id="c"]').element
    list.vm.$emit('choose', { item })
    list.vm.$emit('unchoose', { item })
    list.vm.$emit('update:modelValue', [three[2], three[0], three[1]])
    await flushPromises()
    expect(pinToday).not.toHaveBeenCalled()
  })

  it('picks up by long press on touch, and only by the handle with a mouse', async () => {
    const view = await mountView(...three)
    const list = view.getComponent(VueDraggable)
    expect(list.vm.$props).toMatchObject({ delay: 350, delayOnTouchOnly: true, disabled: false })
    const filter: unknown = list.vm.$props.filter
    if (typeof filter !== 'function') throw new Error('no filter')
    const refuses = (pointerType: string, selector: string): unknown =>
      filter({ pointerType, target: view.get(selector).element })
    expect(refuses('mouse', '[data-open]')).toBe(true)
    expect(refuses('mouse', '[data-handle]')).toBe(false)
    expect(refuses('touch', '[data-open]')).toBe(false)
  })

  it('cannot be dragged while changes are paused', async () => {
    const view = await mountView(...three)
    useServerStatusStore().report('offline')
    await flushPromises()
    expect(view.getComponent(VueDraggable).vm.$props.disabled).toBe(true)
  })
})

describe('TodayView under a finger', () => {
  const later = () => new Promise((resolve) => setTimeout(resolve))
  const reordered = [three[2]!, three[0]!, three[1]!]

  /** What a browser sends when a finger lands, so that the real drag library sees it. */
  function touchDown(target: Element, fingers = 1): void {
    const down = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerType: 'touch',
      isPrimary: true,
      button: 0,
    })
    target.dispatchEvent(down)
    target.dispatchEvent(touchEvent('touchstart', fingers))
  }

  function touchEvent(type: string, fingers: number): TouchEvent {
    const event = new TouchEvent(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'touches', { value: { length: fingers } })
    return event
  }

  async function lift(target: Element, type = 'touchend', fingersLeft = 0): Promise<void> {
    target.dispatchEvent(touchEvent(type, fingersLeft))
    await later()
    await flushPromises()
  }

  async function refreshWith(...items: TodayCandidate[]): Promise<void> {
    serves(...items)
    comeToForeground()
    await flushPromises()
  }

  async function touching(cardId = 'b') {
    const view = await mountView(...three)
    const target = view.get(`[data-card-id="${cardId}"] [data-title]`).element
    touchDown(target)
    return { view, target }
  }

  beforeEach(() => {
    vi.mocked(pinToday).mockReturnValue(new Promise(() => undefined))
  })

  it('holds the list still and saves no order nobody made', async () => {
    const { view, target } = await touching()
    await refreshWith(...reordered)
    expect(titles(view)).toEqual(['Alpha', 'Bravo', 'Charlie'])

    await lift(target)
    expect(titles(view)).toEqual(['Charlie', 'Alpha', 'Bravo'])
    expect(pinToday).not.toHaveBeenCalled()
    expect(useTodayStore().items.map((row) => row.title)).toEqual(['Charlie', 'Alpha', 'Bravo'])
  })

  it('keeps a row that has left the list until the finger is up', async () => {
    const { view, target } = await touching()
    await refreshWith()
    expect(titles(view)).toEqual(['Alpha', 'Bravo', 'Charlie'])
    await lift(target)
    expect(view.text()).toContain('Nothing for today')
  })

  it('lets go when the touch is cancelled', async () => {
    const { view, target } = await touching()
    await refreshWith(...reordered)
    await lift(target, 'touchcancel')
    expect(titles(view)).toEqual(['Charlie', 'Alpha', 'Bravo'])
  })

  it('holds on while another finger is down', async () => {
    const { view, target } = await touching()
    await refreshWith(...reordered)
    await lift(target, 'touchend', 1)
    expect(titles(view)).toEqual(['Alpha', 'Bravo', 'Charlie'])
    await lift(target)
    expect(titles(view)).toEqual(['Charlie', 'Alpha', 'Bravo'])
  })

  it('holds on when the browser cancels the pointer to scroll', async () => {
    const { view, target } = await touching()
    await refreshWith(...reordered)
    target.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }))
    await later()
    await flushPromises()
    expect(titles(view)).toEqual(['Alpha', 'Bravo', 'Charlie'])
    await lift(target)
  })

  it('lets go when the app is put away', async () => {
    const { view } = await touching()
    await refreshWith(...reordered)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(titles(view)).toEqual(['Charlie', 'Alpha', 'Bravo'])
  })

  it('takes a tap on a browser without pointer events, whose mousedown follows it', async () => {
    const view = await mountView(...three)
    const target = view.get('[data-card-id="b"] [data-title]').element
    touchDown(target)
    await lift(target)
    const filter: unknown = view.getComponent(VueDraggable).vm.$props.filter
    if (typeof filter !== 'function') throw new Error('no filter')
    expect(filter(new MouseEvent('mousedown'))).toBe(true)
  })

  it('says so when the card being swiped has left the list', async () => {
    const view = await mountView(...three)
    touchDown(view.get('[data-card-id="b"] [data-title]').element)
    await refreshWith(three[0]!, three[2]!)
    press(view, '[data-card-id="b"] [data-tomorrow-button]')
    await flushPromises()
    expect(moveToTomorrow).not.toHaveBeenCalled()
    expect(useFailuresStore().list[0]?.message).toContain('“Bravo” left the list')
  })
})

describe('TodayView done, tomorrow and Undo', () => {
  beforeEach(() => {
    vi.mocked(finishToday).mockReturnValue(new Promise(() => undefined))
    vi.mocked(moveToTomorrow).mockReturnValue(new Promise(() => undefined))
  })

  const undoButton = (view: VueWrapper) => view.findAll('button').find((b) => b.text() === 'Undo')

  it('counts what is done and offers Undo without taking the focus on a tap', async () => {
    db.tables.project_members = []
    const view = await mountView(...three)
    expect(view.get('[data-today-count]').text()).toBe('0 of 3 done')
    press(view, '[data-card-id="b"] [data-done-button]')
    await flushPromises()
    expect(titles(view)).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(view.get('[data-today-count]').text()).toBe('1 of 3 done')
    expect(announced(view)).toContain('“Bravo” marked done.')
    expect(document.activeElement).toBe(document.body)
  })

  it('takes a keyboard user to Undo when the row has gone', async () => {
    const view = await mountView(...three)
    press(view, '[data-card-id="b"] [data-tomorrow-button]', 0)
    await flushPromises()
    expect(titles(view)).toEqual(['Alpha', 'Charlie'])
    expect(view.get('[data-today-count]').text()).toBe('0 of 2 done')
    expect(document.activeElement).toBe(undoButton(view)?.element)

    press(view, 'button.underline', 0)
    await flushPromises()
    expect(titles(view)).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(undoButton(view)).toBeUndefined()
    expect(document.activeElement).not.toBe(document.body)
  })

  it('forgets the message when the screen is left', async () => {
    const view = await mountView(...three)
    press(view, '[data-card-id="b"] [data-tomorrow-button]')
    await router.push('/elsewhere')
    await router.push('/today')
    await flushPromises()
    expect(undoButton(view)).toBeUndefined()
  })
})

describe('TodayView progress', () => {
  const week = { project_id: 'p1', name: 'Shop', color: '#0f766e', done: 2, open: 3 }
  const ring = (view: VueWrapper) => view.findAll('section[aria-label="Progress"] li')

  it('gives each project a ring with its numbers in words', async () => {
    progress = [week]
    const view = await mountView(...three)
    expect(ring(view).map((li) => li.text().replace(/\s+/g, ' '))).toEqual(['Shop 2 done, 3 open'])
    expect(view.get('section[aria-label="Progress"] svg').attributes('aria-hidden')).toBe('true')
  })

  it('is left out when it cannot be read, and the list is not held up', async () => {
    rpc.mockImplementation((name: string) =>
      name === 'today_candidates'
        ? Promise.resolve({ data: three, error: null })
        : Promise.reject(new Error('down')),
    )
    const view = await visit()
    await flushPromises()
    expect(titles(view)).toHaveLength(3)
    expect(ring(view)).toHaveLength(0)
    expect(view.text()).not.toContain('This week')
  })

  it('keeps the last numbers when a refresh of them fails', async () => {
    progress = [week]
    const view = await mountView(...three)
    rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === 'today_candidates'
          ? { data: three, error: null }
          : { data: null, error: { message: 'down' } },
      ),
    )
    comeToForeground()
    await flushPromises()
    expect(ring(view)).toHaveLength(1)
  })
})

describe('TodayView card sheet', () => {
  const card = candidate({ card_id: CARD_ID, project_id: PROJECT_ID, title: 'Fix the gate' })
  const dialog = (view: VueWrapper) => view.get<HTMLDialogElement>('dialog')

  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.removeAttribute('open')
    }
  })
  afterAll(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  })

  beforeEach(() => {
    db.tables.projects = [{ ...makeProject() }]
    db.tables.board_columns = [makeColumn()]
    db.tables.cards = [{ ...makeFullCard() }]
    db.tables.project_members = [makeMember('u1', 'Ann')]
    useAuthStore().session = { access_token: 't', user: { id: 'u1' } } as Session
  })

  it('opens over the list on a tap and goes back to it, then reads the list again', async () => {
    const view = await mountView(card)
    const row = view.get('li').element
    press(view, '[data-open]')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(`/today?card=${CARD_ID}`)
    expect(dialog(view).element.hasAttribute('open')).toBe(true)
    expect(dialog(view).find<HTMLInputElement>('input').element.value).toBe('Fix the gate')
    expect(dialog(view).text()).toContain('Pin to Today')

    rpc.mockClear()
    router.back()
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/today')
    expect(dialog(view).element.hasAttribute('open')).toBe(false)
    expect(view.get('li').element).toBe(row)
    expect(listLoads()).toBe(1)
  })

  it('opens a card that is not on the list from a link', async () => {
    serves()
    const view = await visit(`/today?card=${CARD_ID}`)
    await flushPromises()
    expect(dialog(view).find<HTMLInputElement>('input').element.value).toBe('Fix the gate')
    press(view, 'button[aria-label="Close"]')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/today')
  })

  it('says so for a card that does not exist', async () => {
    db.tables.cards = []
    serves()
    const view = await visit(`/today?card=${CARD_ID}`)
    await flushPromises()
    expect(dialog(view).text()).toContain('This card doesn’t exist')
  })

  it('sends "done" on the version a save with a lost answer made', async () => {
    vi.mocked(finishToday).mockReturnValue(new Promise(() => undefined))
    const view = await mountView(card)
    press(view, '[data-open]')
    await flushPromises()
    await dialog(view).find('input').setValue('Changed')
    vi.mocked(updateCard).mockImplementation(() => {
      db.tables.cards = [{ ...makeFullCard(), title: 'Changed', version: 2 }]
      return Promise.reject(new ApiError(0, 'Timed out'))
    })
    await dialog(view).find('form').trigger('submit')
    await flushPromises()
    router.back()
    await flushPromises()
    press(view, '[data-done-button]')
    await flushPromises()
    expect(finishToday).toHaveBeenCalledWith('2026-12-26', CARD_ID, 2, 1000)
  })

  it('asks before Back would lose what was typed', async () => {
    const view = await mountView(card)
    press(view, '[data-open]')
    await flushPromises()
    await dialog(view).find('input').setValue('Changed')
    router.back()
    await flushPromises()
    expect(router.currentRoute.value.query.card).toBe(CARD_ID)
    expect(dialog(view).text()).toContain('Discard unsaved changes?')
  })
})

describe('TodayView failures', () => {
  const down = new ApiError(503, 'down')

  it('keeps a swipe that fails after the screen was left', async () => {
    const view = await mountView(candidate({}))
    let fail: (error: unknown) => void = () => undefined
    vi.mocked(finishToday).mockReturnValue(new Promise((_, reject) => (fail = reject)))
    await view.get('[data-done-button]').trigger('click')
    await flushPromises()
    await router.push('/elsewhere')
    fail(down)
    await flushPromises()
    expect(useFailuresStore().list).toMatchObject([{ kind: 'card', cardId: 'c1' }])
  })

  it('leaves the saying to the app, so that nothing is said twice', async () => {
    const view = await mountView(candidate({}))
    vi.mocked(finishToday).mockRejectedValue(down)
    await view.get('[data-done-button]').trigger('click')
    await flushPromises()
    expect(useFailuresStore().list).toHaveLength(1)
    expect(view.text()).not.toContain('was not marked done')
  })

  it('keeps a failed Unpin from the row menu', async () => {
    const view = await mountView(candidate({ reasons: ['pinned'], rank: 1 }))
    vi.mocked(unpinToday).mockRejectedValue(down)
    await view.get('[data-menu]').trigger('click')
    await view
      .findAll('button')
      .find((button) => button.text() === 'Unpin')!
      .trigger('click')
    await flushPromises()
    expect(useFailuresStore().list).toMatchObject([
      { kind: 'pin', projectId: 'p1', title: 'Order boxes', isPinned: false },
    ])
  })
})

describe('TodayView and live changes', () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.removeAttribute('open')
    }
  })
  afterAll(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  })

  it('holds a pressed list still until the finger lifts', async () => {
    const view = await mountView(candidate({ title: 'First' }))
    view.get('ol').element.dispatchEvent(new Event('pointerdown'))
    serves(candidate({ card_id: 'c2', title: 'Arrived' }), candidate({ title: 'First' }))
    await useTodayStore().load()
    await flushPromises()
    expect(titles(view)).toEqual(['First'])
    vi.useRealTimers()
    window.dispatchEvent(new Event('mouseup'))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(titles(view)).toEqual(['Arrived', 'First'])
  })

  it('reads the list again when an event says so', async () => {
    useAuthStore().session = { user: { id: 'u1' }, access_token: 't' } as Session
    const view = await mountView(candidate({ title: 'First' }))
    serves(candidate({ title: 'Renamed elsewhere' }))
    rt.only().emit('cards', 'UPDATE', { id: 'c1' })
    await vi.waitFor(() => expect(titles(view)).toEqual(['Renamed elsewhere']))
  })

  it('listens to the project of a card that is open, and to no other', async () => {
    useAuthStore().session = { user: { id: 'u1' }, access_token: 't' } as Session
    db.tables.projects = [{ ...makeProject() }]
    db.tables.board_columns = [makeColumn()]
    db.tables.cards = [{ ...makeFullCard() }]
    await mountView(candidate({ card_id: CARD_ID, project_id: PROJECT_ID }))
    expect(rt.open()).toHaveLength(1)
    await router.push({ query: { card: CARD_ID } })
    await flushPromises()
    const filters = rt.open().flatMap((channel) => channel.bindings.map((b) => b.filter.filter))
    expect(filters).toContain(`project_id=eq.${PROJECT_ID}`)
    await router.push({ query: {} })
    await flushPromises()
    expect(rt.open()).toHaveLength(1)
  })

  it('says since when it has been failing to refresh', async () => {
    vi.useFakeTimers({ now: NOON })
    const view = await mountView(candidate({ title: 'First' }))
    rpc.mockResolvedValue({ data: null, error: { message: 'down' } })
    comeToForeground()
    for (const delay of [1, ...RETRY_DELAYS_MS]) await vi.advanceTimersByTimeAsync(delay)
    await flushPromises()
    expect(view.text()).toContain('Could not refresh. Last updated 12:00 PM.')
    serves(candidate({ title: 'First' }))
    await vi.advanceTimersByTimeAsync(30_000)
    await flushPromises()
    expect(view.text()).not.toContain('Last updated')
  })
})

// The real drag library, lifting and moving a row with a finger while the list changes.
describe('TodayView dragging while the list changes', () => {
  const ROW = 60
  const eight = [...'abcdefgh'].map((card_id, index) =>
    candidate({ card_id, title: card_id.toUpperCase(), rank: (index + 1) * 1000, version: 1 }),
  )
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  /** The same rows in another order with the ranks another device gave them. */
  const saved = (ids: string, ranks: Record<string, number>): TodayCandidate[] =>
    [...ids].flatMap((id) =>
      eight
        .filter((row) => row.card_id === id)
        .map((row) => ({ ...row, rank: ranks[id] ?? row.rank })),
    )
  const elsewhere = saved('hgbcdefa', { h: 100, g: 200, a: 9000 })

  const sent = () => vi.mocked(pinToday).mock.calls.map(([body]) => [body.card_id, body.rank])
  const rowOf = (view: VueWrapper, id: string): HTMLElement =>
    view.get<HTMLElement>(`li[data-card-id="${id}"]`).element

  // jsdom lays nothing out: rows are given places by their order, for the library to hit.
  beforeEach(() => {
    // The library's drag-over loop is an interval.
    vi.useRealTimers()
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const isRow = this.matches('li[data-card-id]')
      const index = isRow ? [...(this.parentElement?.children ?? [])].indexOf(this) : 0
      return new DOMRect(0, index * ROW, 300, isRow ? ROW : 8 * ROW)
    })
    vi.mocked(pinToday).mockReturnValue(new Promise(() => undefined))
  })

  /** A long press on a row, which is then carried to where `over` is. */
  async function carry(view: VueWrapper, id: string, over: string) {
    const target = rowOf(view, id).querySelector('[data-title]')!
    const from = [...'abcdefgh'].indexOf(id) * ROW + ROW / 2
    const to = [...'abcdefgh'].indexOf(over) * ROW + ROW / 2
    const at = (y: number) => ({ bubbles: true, cancelable: true, clientX: 50, clientY: y })
    const pointer = (type: string, y: number): PointerEvent =>
      new PointerEvent(type, { ...at(y), pointerType: 'touch', isPrimary: true, button: 0 })
    target.dispatchEvent(pointer('pointerdown', from))
    target.dispatchEvent(new TouchEvent('touchstart', at(from)))
    await wait(400)
    document.elementFromPoint = () => rowOf(view, over)
    // Below the middle of the row when going down, above it going up.
    const end = to + (to > from ? 10 : -10)
    for (const y of [from + 10, end, end]) {
      document.dispatchEvent(pointer('pointermove', y))
      await wait(80)
    }
    return {
      async drop(): Promise<void> {
        document.dispatchEvent(pointer('pointerup', end))
        target.dispatchEvent(new TouchEvent('touchend', at(end)))
        await wait(10)
        await flushPromises()
      },
    }
  }

  async function arrives(...items: TodayCandidate[]): Promise<void> {
    serves(...items)
    await useTodayStore().load()
    await flushPromises()
  }

  const messages = () => useFailuresStore().list.map((failure) => failure.message)

  afterEach(() => Reflect.deleteProperty(document, 'elementFromPoint'))

  it('saves a drop on an unchanged list', async () => {
    const view = await mountView(...eight)
    const finger = await carry(view, 'c', 'd')
    await finger.drop()
    expect(titles(view).join('')).toBe('ABDCEFGH')
    expect(sent()).toEqual([['c', 4500]])
  })

  it('moves only the dragged card when the ranks changed while it was held', async () => {
    const view = await mountView(...eight)
    const finger = await carry(view, 'c', 'd')
    await arrives(...elsewhere)
    expect(titles(view).join('')).not.toBe('HGBCDEFA')
    // What the server answers from here on, so that the load after the write is beside the point.
    await finger.drop()
    expect(titles(view).join('')).toBe('HGBDCEFA')
    expect(sent()).toEqual([['c', 4500]])
    expect(messages()).toEqual([])
  })

  it('says so and writes nothing when the dragged card left the list meanwhile', async () => {
    const view = await mountView(...eight)
    const finger = await carry(view, 'c', 'd')
    await arrives(...eight.filter((row) => row.card_id !== 'c'))
    await finger.drop()
    expect(sent()).toEqual([])
    expect(messages()).toEqual(['“C” is no longer on your Today list, so it was not moved.'])
    expect(titles(view).join('')).toBe('ABDEFGH')
  })

  it('moves only that card with "Move down" pressed as the list changes', async () => {
    const view = await mountView(...eight)
    await openMenu(view, 'c')
    const down = view.get('[data-card-id="c"] [data-move="down"]').element
    down.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }))
    await arrives(...elsewhere)
    press(view, '[data-card-id="c"] [data-move="down"]')
    await flushPromises()
    expect(titles(view).join('')).toBe('HGBDCEFA')
    expect(sent()).toEqual([['c', 4500]])
  })

  it('places only the moved card when its save has to be planned again', async () => {
    let refuse: (error: Error) => void = () => undefined
    vi.mocked(pinToday).mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)))
    const view = await mountView(...eight)
    await openMenu(view, 'c')
    // Two moves; the second waits for the first.
    press(view, '[data-card-id="c"] [data-move="down"]')
    await flushPromises()
    press(view, '[data-card-id="c"] [data-move="down"]')
    await flushPromises()
    serves(...elsewhere)
    refuse(new ApiError(503, 'down'))
    await flushPromises()
    // Between E and F in the list as the server has it, where the second move left it.
    expect(sent().slice(1)).toEqual([['c', 5500]])
  })
})
