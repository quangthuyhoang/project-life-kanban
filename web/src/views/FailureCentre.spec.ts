// Tests for what the app shell says was not saved: announced once, actionable, and held on to.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const push = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
vi.mock('@/lib/supabase', () => ({ supabase: db }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  createCard: vi.fn(),
  getMe: vi.fn().mockResolvedValue({ timezone: 'UTC' }),
  pinToday: vi.fn(),
  unpinToday: vi.fn(),
}))
vi.mock('@/router', () => ({ router: {} }))

import { ApiError, createCard, pinToday, unpinToday } from '@/api/client'
import { toDraft } from '@/lib/cardForm'
import FailureCentre from '@/views/FailureCentre.vue'
import { useAuthStore } from '@/stores/auth'
import { useFailuresStore } from '@/stores/failures'
import { useServerStatusStore } from '@/stores/serverStatus'
import { useTodayStore } from '@/stores/today'
import { CARD_ID, makeFullCard, PROJECT_ID } from '@/stores/board.fixtures'

enableAutoUnmount(afterEach)

let view: VueWrapper

/** Whether leaving the page now would be questioned. */
function asksBeforeLeaving(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

const button = (name: string) => view.findAll('button').find((b) => b.text() === name)!
const announced = (): string => view.get('[role="status"]').text()
const add = {
  kind: 'add',
  projectId: PROJECT_ID,
  columnId: 'todo',
  cardId: CARD_ID,
  title: 'Buy milk',
  message: 'Could not add “Buy milk”.',
} as const

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  db.reset()
  Object.assign(useAuthStore(), { session: { user: { id: 'u1' } } })
  view = mount(FailureCentre)
})

describe('FailureCentre', () => {
  it('says nothing, and lets the page be left, while nothing has failed', () => {
    expect(view.find('section').exists()).toBe(false)
    expect(announced()).toBe('')
    expect(asksBeforeLeaving()).toBe(false)
  })

  it('announces each failure politely, counts them and asks before leaving', async () => {
    const failures = useFailuresStore()
    failures.report(add)
    await flushPromises()
    expect(announced()).toBe('Could not add “Buy milk”.')
    failures.report({ kind: 'project', projectId: PROJECT_ID, message: 'Archiving failed.' })
    await flushPromises()
    expect(announced()).toBe('Archiving failed.')
    expect(view.get('h2').text()).toBe('Not saved (2)')
    expect(view.find('[role="alert"]').exists()).toBe(false)
    expect(asksBeforeLeaving()).toBe(true)
    for (const failure of failures.list) failures.dismiss(failure.key)
    await flushPromises()
    expect(asksBeforeLeaving()).toBe(false)
  })

  it('asks before leaving while a write is on its way', async () => {
    vi.mocked(createCard).mockReturnValue(new Promise(() => undefined))
    useFailuresStore().report(add)
    await flushPromises()
    await button('Try again').trigger('click')
    useFailuresStore().list.forEach((failure) => useFailuresStore().dismiss(failure.key))
    await flushPromises()
    expect(asksBeforeLeaving()).toBe(true)
  })

  it('shows what was typed and opens the card it was typed into', async () => {
    const card = makeFullCard()
    const draft = { ...toDraft(card, 'UTC'), title: 'Typed title', notes: 'Typed notes' }
    const failure = { kind: 'save', projectId: PROJECT_ID, card, draft, timeZone: 'UTC' } as const
    useFailuresStore().report({ ...failure, message: 'Not saved.' })
    await flushPromises()
    expect(view.get('details').text()).toContain('Typed title')
    expect(view.get('details').text()).toContain('Typed notes')
    await button('Open card').trigger('click')
    expect(push).toHaveBeenCalledWith({
      path: `/projects/${PROJECT_ID}`,
      query: { card: card.id },
    })
  })

  it('does not try again while changes are paused, and says why', async () => {
    useFailuresStore().report(add)
    useServerStatusStore().report('offline')
    await flushPromises()
    expect(button('Try again').attributes('disabled')).toBeDefined()
    expect(view.text()).toContain('Changes paused:')
  })

  it('says that a retry worked', async () => {
    vi.mocked(createCard).mockResolvedValue(makeFullCard({ title: 'Buy milk' }))
    useFailuresStore().report(add)
    await flushPromises()
    await button('Try again').trigger('click')
    await flushPromises()
    expect(announced()).toBe('Saved.')
    expect(view.find('section').exists()).toBe(false)
  })

  const pinFailure = {
    kind: 'pin',
    projectId: PROJECT_ID,
    cardId: CARD_ID,
    title: 'Buy milk',
    isPinned: false,
    message: '“Buy milk” was not unpinned from Today.',
  } as const

  const labels = () => view.findAll('button').map((b) => b.text())

  it.each([
    ['a pin', pinFailure, ['Try again', 'Open card', 'Dismiss']],
    [
      'a move',
      { kind: 'card', projectId: PROJECT_ID, cardId: CARD_ID, message: 'Not moved.' },
      ['Open card', 'Dismiss'],
    ],
    ['an order', { kind: 'order', message: 'Order lost.' }, ['Open Today', 'Dismiss']],
  ] as const)('offers for %s what can be done about it', async (_, failure, expected) => {
    useFailuresStore().report(failure)
    await flushPromises()
    expect(labels()).toEqual(expected)
  })

  it('opens Today for an order that was not saved', async () => {
    useFailuresStore().report({ kind: 'order', message: 'Order lost.' })
    await flushPromises()
    await button('Open Today').trigger('click')
    expect(push).toHaveBeenCalledWith('/today')
  })

  it.each([
    ['unpin', false, unpinToday, pinToday],
    ['pin', true, pinToday, unpinToday],
  ] as const)('sends a failed %s again, once', async (_, isPinned, sent, other) => {
    vi.mocked(sent).mockRejectedValueOnce(new ApiError(503, 'down'))
    useFailuresStore().report({ ...pinFailure, isPinned })
    await flushPromises()
    await button('Try again').trigger('click')
    await flushPromises()
    // Failed again: still one entry, with today's reason.
    expect(useFailuresStore().list).toHaveLength(1)
    expect(view.text()).toContain('The server is having trouble')
    await button('Try again').trigger('click')
    await flushPromises()
    expect(sent).toHaveBeenCalledTimes(2)
    expect(other).not.toHaveBeenCalled()
    expect(announced()).toBe('Saved.')
    expect(view.find('section').exists()).toBe(false)
  })

  it('asks before leaving while a Today write is on its way', async () => {
    vi.mocked(unpinToday).mockReturnValue(new Promise(() => undefined))
    expect(asksBeforeLeaving()).toBe(false)
    useTodayStore()
      .unpin(CARD_ID, { projectId: PROJECT_ID, title: 'Buy milk' })
      .catch(() => undefined)
    await flushPromises()
    expect(asksBeforeLeaving()).toBe(true)
  })
})
