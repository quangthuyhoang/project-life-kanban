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
}))
vi.mock('@/router', () => ({ router: {} }))

import { createCard } from '@/api/client'
import { toDraft } from '@/lib/cardForm'
import FailureCentre from '@/views/FailureCentre.vue'
import { useAuthStore } from '@/stores/auth'
import { useFailuresStore } from '@/stores/failures'
import { useServerStatusStore } from '@/stores/serverStatus'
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
})
