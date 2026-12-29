// Tests for live changes as a user sees them: the open card, its discussion and the stale line, on
// the board, with the real router, stores and sheet.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
const rt = await vi.hoisted(async () =>
  (await import('@/lib/realtime.fixtures')).createFakeRealtime(),
)
vi.mock('@/lib/supabase', () => ({
  supabase: {
    ...rt,
    from: (table: string) => db.from(table),
    auth: { getSession: async () => ({ data: { session: null }, error: null }) },
  },
}))
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  getMe: vi.fn(),
  updateCard: vi.fn(),
  completeCard: vi.fn(),
}))

import { ApiError, getMe, updateCard } from '@/api/client'
import { RETRY_DELAYS_MS } from '@/composables/useRefreshOnResume'
import { CHANGED_ELSEWHERE } from '@/composables/useCardSheet'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import { useServerStatusStore } from '@/stores/serverStatus'
import BoardView from '@/views/BoardView.vue'
import {
  CARD_ID,
  makeColumn,
  makeFullCard,
  makeMember,
  makeProject,
  PROJECT_ID,
} from '@/stores/board.fixtures'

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

enableAutoUnmount(afterEach)
let view: VueWrapper

async function visit(path = `/projects/${PROJECT_ID}?card=${CARD_ID}`): Promise<void> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/projects/:projectId', component: BoardView, props: true }],
  })
  await router.push(path)
  view = mount(defineComponent({ render: () => h(RouterView) }), {
    global: { plugins: [router], stubs: { RouterLink: true } },
    attachTo: document.body,
  })
  await flushPromises()
}

const dialog = () => view.get('dialog')
const alertText = (): string =>
  dialog()
    .findAll('[role="alert"]')
    .map((alert) => alert.text())
    .join(' ')
const field = <T extends Element = HTMLInputElement>(label: string) => {
  const found = view.findAll('label').find((l) => l.text() === label)
  return view.get<T>(`[id="${found?.attributes('for')}"]`)
}
async function save(): Promise<void> {
  await view.get('dialog form[id]').trigger('submit')
  await flushPromises()
}

/** Someone else's write, heard of the way a reload or an event hears of it. */
async function theirs(overrides: Parameters<typeof makeFullCard>[0]): Promise<void> {
  db.tables.cards = [{ ...makeFullCard({ version: 2, ...overrides }) }]
  await useBoardStore().load(PROJECT_ID)
  await flushPromises()
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  rt.reset()
  db.reset()
  db.tables.projects = [{ ...makeProject() }]
  db.tables.project_members = [makeMember('u1', 'Ann')]
  db.tables.board_columns = [
    makeColumn(),
    makeColumn({ id: 'done', name: 'Done', category: 'done', position: 2 }),
  ]
  db.tables.cards = [{ ...makeFullCard() }]
  vi.mocked(getMe).mockResolvedValue({
    id: 'u1',
    email: null,
    display_name: 'Ann',
    avatar_url: null,
    timezone: 'UTC',
  })
  Object.assign(useAuthStore(), { session: { user: { id: 'u1' } } })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the open card changing elsewhere', () => {
  it('follows it in an untouched form and says what changed', async () => {
    await visit()
    await theirs({ title: 'Their title', priority: 3 })
    expect(field('Title').element.value).toBe('Their title')
    expect(alertText()).toContain(CHANGED_ELSEWHERE)
    expect(alertText()).toContain('Title is now “Their title”.')
    expect(alertText()).toContain('Priority is now High.')
    expect(alertText()).not.toContain('Your text is kept')
  })

  it('gathers what several changes did', async () => {
    await visit()
    await theirs({ title: 'Their title' })
    await theirs({ title: 'Their title', priority: 3, version: 3 })
    expect(alertText()).toContain('Title is now “Their title”.')
    expect(alertText()).toContain('Priority is now High.')
  })

  it('keeps typed text, and lets the save be refused before it can replace theirs', async () => {
    vi.mocked(updateCard).mockRejectedValueOnce(
      new ApiError(409, 'conflict', { code: 'version_conflict' }),
    )
    await visit()
    await field('Title').setValue('Mine')
    await theirs({ title: 'Their title', body_md: 'Their notes' })
    expect(field('Title').element.value).toBe('Mine')
    expect(alertText()).toContain('Title is now “Their title”.')
    expect(alertText()).toContain('Your text is kept. Saving will ask you first.')

    await save()
    expect(updateCard).toHaveBeenCalledWith(CARD_ID, { title: 'Mine', version: 1 })
    expect(alertText()).toContain('changed somewhere else')
    expect(alertText()).toContain('Save again to use it.')
    expect(alertText()).not.toContain(CHANGED_ELSEWHERE)

    const saved = makeFullCard({ title: 'Mine', body_md: 'Their notes', version: 3 })
    vi.mocked(updateCard).mockResolvedValue(saved)
    await save()
    expect(updateCard).toHaveBeenLastCalledWith(CARD_ID, { title: 'Mine', version: 2 })
    expect(alertText()).toBe('')
  })

  it('takes their card in once the typed text is taken back', async () => {
    await visit()
    await field('Title').setValue('Mine')
    await theirs({ title: 'Their title' })
    await field('Title').setValue('Fix the gate')
    await flushPromises()
    expect(field('Title').element.value).toBe('Their title')
  })

  it('drops from the notice what has been changed back, while text is typed', async () => {
    await visit()
    await field('Title').setValue('Mine')
    await theirs({ priority: 3 })
    await theirs({ body_md: 'Their notes', version: 3 })
    expect(alertText()).toContain('Notes were edited.')
    expect(alertText()).not.toContain('Priority')
    await theirs({ version: 4 })
    expect(alertText()).toBe('')
  })

  it('drops the notice once a save made on their card succeeds', async () => {
    vi.mocked(updateCard).mockResolvedValue(
      makeFullCard({ title: 'Mine', priority: 3, version: 3 }),
    )
    await visit()
    await theirs({ priority: 3 })
    await field('Title').setValue('Mine')
    expect(alertText()).toContain('Save to use it.')
    await save()
    expect(updateCard).toHaveBeenCalledWith(CARD_ID, { title: 'Mine', version: 2 })
    expect(alertText()).toBe('')
  })

  it.each(['the sheet', 'the board'])(
    'says nothing when the event for a write from %s beats its answer',
    async (source) => {
      let answer: (saved: ReturnType<typeof makeFullCard>) => void = () => undefined
      vi.mocked(updateCard).mockReturnValue(new Promise((resolve) => (answer = resolve)))
      await visit()
      if (source === 'the sheet') {
        await field('Title').setValue('Ours')
        await save()
      } else {
        void useBoardStore().updateCard(CARD_ID, { title: 'Ours' })
      }
      await theirs({ title: 'Ours' })
      expect(alertText()).toBe('')
      answer(makeFullCard({ title: 'Ours', version: 2 }))
      await flushPromises()
      expect(alertText()).toBe('')
    },
  )

  it('takes in without a word a change to nothing the form shows', async () => {
    vi.mocked(updateCard).mockResolvedValue(makeFullCard({ title: 'Mine', version: 3 }))
    await visit()
    await field('Title').setValue('Mine')
    await theirs({ position: 99 })
    expect(alertText()).toBe('')
    await save()
    expect(updateCard).toHaveBeenCalledWith(CARD_ID, { title: 'Mine', version: 2 })
  })

  it('says nothing about our own write made outside the form', async () => {
    vi.mocked(updateCard).mockResolvedValue(makeFullCard({ title: 'Ours', version: 2 }))
    await visit()
    await useBoardStore().updateCard(CARD_ID, { title: 'Ours' })
    await flushPromises()
    expect(alertText()).toBe('')
  })

  it('says nothing, and marks nothing as seen, for the version the form already has', async () => {
    await visit()
    await theirs({ version: 1 })
    expect(alertText()).toBe('')
  })

  it('forgets the notice once another card is opened', async () => {
    await visit()
    await theirs({ title: 'Their title' })
    await view.get('button[aria-label="Close"]').trigger('click')
    await flushPromises()
    await view.get('li button').trigger('click')
    await flushPromises()
    expect(alertText()).toBe('')
  })

  it('arrives as a Realtime event too', async () => {
    vi.useFakeTimers()
    await visit()
    await vi.advanceTimersByTimeAsync(1)
    const card = { ...makeFullCard({ title: 'By event', version: 2 }) }
    db.tables.cards = [card]
    rt.only().emit('cards', 'UPDATE', card)
    await vi.advanceTimersByTimeAsync(100)
    await flushPromises()
    expect(field('Title').element.value).toBe('By event')
  })

  it('reads the activity again when the card or its comments change', async () => {
    await visit()
    const reads = () => db.requests.filter((r) => r.table === 'card_events').length
    await view
      .findAll('button')
      .find((b) => b.text().startsWith('Activity') && b.attributes('aria-controls'))
      ?.trigger('click')
    await flushPromises()
    // Typed text: the form stays on the old version, the board does not.
    await field('Title').setValue('Mine')
    const first = reads()
    await theirs({ title: 'Their title' })
    expect(reads()).toBeGreaterThan(first)
  })
})

describe('a member being removed', () => {
  it('reads the board again, though the event names nothing', async () => {
    vi.useFakeTimers()
    await visit(`/projects/${PROJECT_ID}`)
    await vi.advanceTimersByTimeAsync(1)
    expect(view.text()).toContain('Fix the gate')
    // What a removed member can still read: nothing.
    db.tables.projects = []
    db.tables.project_members = []
    db.tables.board_columns = []
    db.tables.cards = []
    rt.only().emit('project_members', 'DELETE')
    await vi.advanceTimersByTimeAsync(100)
    await flushPromises()
    expect(view.text()).not.toContain('Fix the gate')
  })
})

describe('the board failing to refresh', () => {
  const line = () => view.findAll('[role="status"]').find((p) => p.text().includes('Last updated'))

  async function failToRefresh(): Promise<void> {
    db.intercept = () => Promise.resolve({ data: null, error: new Error('down'), count: null })
    window.dispatchEvent(new Event('online'))
    for (const delay of [1, ...RETRY_DELAYS_MS]) await vi.advanceTimersByTimeAsync(delay)
    await flushPromises()
  }

  beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-26T12:00:00Z') }))

  it('says when it was last up to date, until a load works again', async () => {
    await visit(`/projects/${PROJECT_ID}`)
    expect(line()).toBeUndefined()
    await failToRefresh()
    expect(line()?.text()).toBe('Could not refresh. Last updated 12:00 PM.')
    db.intercept = null
    await vi.advanceTimersByTimeAsync(30_000)
    await flushPromises()
    expect(line()).toBeUndefined()
  })

  it('leaves the reason to "Changes paused" when changes are paused', async () => {
    await visit(`/projects/${PROJECT_ID}`)
    useServerStatusStore().report('offline')
    await failToRefresh()
    expect(view.text()).toContain('Changes paused')
    expect(line()?.text()).toBe('Last updated 12:00 PM.')
  })
})
