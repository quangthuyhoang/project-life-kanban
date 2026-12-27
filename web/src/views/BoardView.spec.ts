// Tests for BoardView: data states, column content and the column buttons' current marker.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
vi.mock('@/lib/supabase', () => ({ supabase: db }))
// The card sheet's routing is tested with the real router in BoardView.cards.spec.ts.
vi.mock('vue-router', async (original) => ({
  ...(await original<typeof import('vue-router')>()),
  useRoute: () => ({ query: {} }),
  useRouter: () => ({}),
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn(),
}))
vi.mock('@/api/client', () => ({
  getMe: vi.fn().mockResolvedValue({ timezone: 'UTC' }),
  ApiError: class ApiError extends Error {},
}))

import BoardView from '@/views/BoardView.vue'
import { RETRY_DELAYS_MS } from '@/composables/useRefreshOnResume'
import { useServerStatusStore } from '@/stores/serverStatus'
import {
  makeCard,
  makeColumn,
  makeProject,
  OTHER_PROJECT_ID,
  PROJECT_ID,
} from '@/stores/board.fixtures'

const COLUMN_WIDTH = 300
const scrollTo = vi.fn()
let isReducedMotion = false
let wrapper: VueWrapper | null = null

async function mountView(projectId: string = PROJECT_ID): Promise<VueWrapper> {
  wrapper = mount(BoardView, {
    props: { projectId },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
  await flushPromises()
  return wrapper
}

/** jsdom has no layout, so give the columns positions and return a way to scroll between them. */
function layOut(view: VueWrapper): (left: number) => Promise<void> {
  const sections = view.findAll('section')
  sections.forEach((section, index) => {
    Object.defineProperty(section.element, 'offsetLeft', { value: index * COLUMN_WIDTH })
  })
  const scroller = sections[0]?.element.parentElement
  if (!scroller) throw new Error('no scroller')
  scroller.scrollTo = scrollTo
  return async (left) => {
    scroller.scrollLeft = left
    scroller.dispatchEvent(new Event('scroll'))
    await flushPromises()
  }
}

function currentTab(view: VueWrapper): string[] {
  return view.findAll('nav button[aria-current="true"]').map((button) => button.text())
}

async function tapTab(view: VueWrapper, index: number): Promise<void> {
  await view.findAll('nav button')[index]?.trigger('click')
}

beforeEach(() => {
  setActivePinia(createPinia())
  db.reset()
  db.tables.projects = [
    { ...makeProject() },
    { ...makeProject({ id: OTHER_PROJECT_ID, name: 'Work' }) },
  ]
  db.tables.board_columns = [
    makeColumn(),
    makeColumn({ id: 'doing', name: 'Doing', category: 'in_progress', position: 2 }),
    makeColumn({ id: 'done', name: 'Done', category: 'done', position: 3 }),
  ]
  db.tables.cards = [
    makeCard({ critical: true, critical_reason: 'Dog gets out', due_at: '2000-01-02T12:00:00Z' }),
    makeCard({ id: 'c2', column_id: 'done', title: 'Paint', due_at: '2000-01-02T12:00:00Z' }),
  ]
  scrollTo.mockClear()
  isReducedMotion = false
  vi.stubGlobal('matchMedia', () => ({ matches: isReducedMotion }))
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  vi.unstubAllGlobals()
})

describe('BoardView', () => {
  it('shows the project name, columns with counts, cards and badges', async () => {
    const view = await mountView()
    expect(view.get('h1').text()).toBe('House')
    expect(view.getComponent(RouterLinkStub).props('to')).toBe('/projects')
    const [todo, , done] = view.findAll('section')
    expect(todo?.get('h2').text()).toContain('To do')
    expect(todo?.get('h2').text()).toContain('1 card')
    expect(todo?.text()).toContain('Fix the gate')
    expect(todo?.text()).toContain('Critical: Dog gets out')
    expect(todo?.text()).toContain('Overdue')
    expect(done?.text()).toContain('Paint')
    expect(done?.text()).not.toContain('Overdue')
  })

  it('never shows a completed card as overdue, whatever its column', async () => {
    db.tables.cards = [
      makeCard({ due_at: '2000-01-02T12:00:00Z', completed_at: '2000-01-03T12:00:00Z' }),
    ]
    const view = await mountView()
    expect(view.get('li').text()).toContain('Jan 2, 2000')
    expect(view.get('li').text()).not.toContain('Overdue')
  })

  it('labels each column region by its heading', async () => {
    const view = await mountView()
    for (const section of view.findAll('section')) {
      expect(section.attributes('aria-labelledby')).toBe(section.get('h2').attributes('id'))
    }
  })

  it('presents each card as a button that says what is on it', async () => {
    const view = await mountView()
    const card = view.get('li button')
    expect(card.attributes('type')).toBe('button')
    expect(card.attributes('aria-haspopup')).toBe('dialog')
    expect(card.text()).toContain('Fix the gate')
    expect(card.text()).toContain('Critical: Dog gets out')
  })

  it('gives only an overflowing column a named tab stop', async () => {
    const scrollHeight = vi
      .spyOn(Element.prototype, 'scrollHeight', 'get')
      .mockImplementation(function (this: Element) {
        return this.textContent?.includes('Fix the gate') ? 500 : 0
      })
    const view = await mountView()
    const [todo, done] = view.findAll('ul')
    expect(todo?.attributes('tabindex')).toBe('0')
    expect(todo?.attributes('aria-labelledby')).toBe(view.get('h2').attributes('id'))
    expect(done?.attributes('tabindex')).toBeUndefined()
    scrollHeight.mockRestore()
  })

  it('says a column with nothing in it has no cards', async () => {
    const view = await mountView()
    expect(view.findAll('section')[1]?.text()).toContain('No cards')
  })

  it('shows a loading state before the queries resolve', () => {
    db.intercept = () => new Promise(() => undefined)
    wrapper = mount(BoardView, {
      props: { projectId: PROJECT_ID },
      global: { stubs: { RouterLink: RouterLinkStub } },
    })
    expect(wrapper.get('[role="status"]').text()).toContain('Loading board')
  })

  it('shows an error with a working Retry', async () => {
    db.intercept = () => Promise.resolve({ data: null, error: new Error('boom'), count: null })
    const view = await mountView()
    expect(view.get('[role="alert"]').text()).toContain('Could not load this board')
    db.intercept = null
    await view.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(view.get('h1').text()).toBe('House')
  })

  it('shows Board not found for a project that returns nothing', async () => {
    db.tables.projects = []
    const view = await mountView()
    expect(view.get('h1').text()).toBe('Board not found')
    expect(view.find('section').exists()).toBe(false)
  })

  it('says when a board has no columns', async () => {
    db.tables.board_columns = []
    db.tables.cards = []
    const view = await mountView()
    expect(view.text()).toContain('No columns yet')
    expect(view.find('nav').exists()).toBe(false)
  })

  it('shows the paused line while the server is offline', async () => {
    const view = await mountView()
    useServerStatusStore().report('offline')
    await flushPromises()
    expect(view.text()).toContain('Changes paused: the server is unreachable')
  })

  it('loads the other board when the route id changes', async () => {
    const view = await mountView()
    await view.setProps({ projectId: OTHER_PROJECT_ID })
    await flushPromises()
    expect(view.get('h1').text()).toBe('Work')
    expect(view.text()).not.toContain('Fix the gate')
  })

  it('marks the column that has been scrolled to', async () => {
    const view = await mountView()
    const scroll = layOut(view)
    expect(currentTab(view)).toEqual(['To do'])
    await scroll(COLUMN_WIDTH * 2)
    expect(currentTab(view)).toEqual(['Done'])
  })

  it('opens another board on its first column', async () => {
    db.tables.board_columns = [
      makeColumn(),
      makeColumn({ id: 'done', name: 'Done', category: 'done', position: 2 }),
      makeColumn({ id: 'theirs-todo', project_id: OTHER_PROJECT_ID, name: 'Plan' }),
      makeColumn({ id: 'theirs-done', project_id: OTHER_PROJECT_ID, name: 'Shipped', position: 2 }),
    ]
    const view = await mountView()
    await layOut(view)(COLUMN_WIDTH)
    expect(currentTab(view)).toEqual(['Done'])
    await view.setProps({ projectId: OTHER_PROJECT_ID })
    await flushPromises()
    expect(currentTab(view)).toEqual(['Plan'])
  })

  it('jumps to a tapped column without marking the ones passed on the way', async () => {
    const view = await mountView()
    const scroll = layOut(view)
    await tapTab(view, 2)
    expect(scrollTo).toHaveBeenCalledWith({ left: COLUMN_WIDTH * 2, behavior: 'smooth' })
    await scroll(COLUMN_WIDTH)
    expect(currentTab(view)).toEqual(['Done'])
    await scroll(COLUMN_WIDTH * 2)
    await scroll(COLUMN_WIDTH)
    expect(currentTab(view)).toEqual(['Doing'])
  })

  it('follows the finger again if a jump is interrupted', async () => {
    const view = await mountView()
    const scroll = layOut(view)
    await tapTab(view, 2)
    await view.get('section').trigger('pointerdown')
    await scroll(0)
    expect(currentTab(view)).toEqual(['To do'])
  })

  it('jumps without animation when reduced motion is preferred', async () => {
    isReducedMotion = true
    const view = await mountView()
    layOut(view)
    await tapTab(view, 1)
    expect(scrollTo).toHaveBeenCalledWith({ left: COLUMN_WIDTH, behavior: 'auto' })
  })
})

describe('BoardView refreshing', () => {
  function comeToForeground(): void {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
  }

  const cardReads = (): number => db.requests.filter((r) => r.table === 'cards').length

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['the page comes back to the foreground', comeToForeground],
    ['the connection returns', () => window.dispatchEvent(new Event('online'))],
  ])('refreshes when %s, keeping columns and scroll positions', async (_, resume) => {
    const view = await mountView()
    const list = view.get('section ul').element
    const scroller = view.get('section').element.parentElement
    if (!scroller) throw new Error('no scroller')
    list.scrollTop = 120
    scroller.scrollLeft = 300
    db.tables.cards = [makeCard({ title: 'Fix the fence' })]

    resume()
    expect(view.find('[role="status"]').exists()).toBe(false)
    await flushPromises()

    expect(view.text()).toContain('Fix the fence')
    expect(view.get('section ul').element).toBe(list)
    expect(view.get('section').element.parentElement).toBe(scroller)
    expect([list.scrollTop, scroller.scrollLeft]).toEqual([120, 300])
  })

  it('refreshes the project the route shows now', async () => {
    const view = await mountView()
    await view.setProps({ projectId: OTHER_PROJECT_ID })
    await flushPromises()
    db.requests.length = 0
    comeToForeground()
    await flushPromises()
    const filters = db.requests.map((r) => r.filters.project_id ?? r.filters.id)
    expect(new Set(filters)).toEqual(new Set([OTHER_PROJECT_ID]))
  })

  it('stops refreshing once the board is left', async () => {
    const view = await mountView()
    view.unmount()
    wrapper = null
    const before = cardReads()
    comeToForeground()
    await flushPromises()
    expect(cardReads()).toBe(before)
  })

  it('refreshes an error silently, and shows loading on Retry', async () => {
    db.intercept = () => Promise.resolve({ data: null, error: new Error('down'), count: null })
    const view = await mountView()
    comeToForeground()
    expect(view.find('[role="status"]').exists()).toBe(false)
    await flushPromises()
    expect(view.find('[role="alert"]').exists()).toBe(true)

    db.intercept = null
    await view.get('button').trigger('click')
    expect(view.find('[role="status"]').exists()).toBe(true)
    await flushPromises()
    expect(view.text()).toContain('Fix the gate')
  })

  it('tries a failed refresh again by itself', async () => {
    vi.useFakeTimers()
    const view = await mountView()
    db.intercept = () => Promise.resolve({ data: null, error: new Error(), count: null })
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    db.intercept = null
    db.tables.cards = [makeCard({ title: 'Newer' })]
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0] ?? 0)
    expect(view.text()).toContain('Newer')
    vi.useRealTimers()
  })

  it('keeps "not found" on screen when a refresh fails', async () => {
    db.tables.projects = []
    const view = await mountView()
    db.intercept = () => Promise.resolve({ data: null, error: new Error('down'), count: null })
    comeToForeground()
    await flushPromises()
    expect(view.text()).toContain('Board not found')
  })
})
