// Tests for the card sheet on the board, with the real router, stores and sheet.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import {
  createMemoryHistory,
  createRouter,
  createWebHistory,
  RouterView,
  type Router,
} from 'vue-router'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
vi.mock('@/lib/supabase', () => ({ supabase: db }))
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  getMe: vi.fn(),
  createCard: vi.fn(),
  updateCard: vi.fn(),
  completeCard: vi.fn(),
}))

import { ApiError, createCard, getMe, updateCard } from '@/api/client'
import BoardView from '@/views/BoardView.vue'
import { useAuthStore } from '@/stores/auth'
import { useServerStatusStore } from '@/stores/serverStatus'
import {
  CARD_ID,
  makeColumn,
  makeFullCard,
  makeMember,
  makeProject,
  PROJECT_ID,
} from '@/stores/board.fixtures'

const BOARD = `/projects/${PROJECT_ID}`
const conflict = new ApiError(409, 'conflict', { code: 'version_conflict' })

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

let router: Router
let view: VueWrapper

enableAutoUnmount(afterEach)

async function visit(path: string = BOARD, history = createMemoryHistory()): Promise<void> {
  router = createRouter({
    history,
    routes: [
      { path: '/projects/:projectId', component: BoardView, props: true },
      { path: '/projects', component: { render: () => h('p', 'all projects') } },
    ],
  })
  await router.push(path)
  view = mount(defineComponent({ render: () => h(RouterView) }), {
    global: { plugins: [router] },
    attachTo: document.body,
  })
  await flushPromises()
}

const dialog = () => view.get('dialog')
const isOpen = (): boolean => dialog().element.hasAttribute('open')
const button = (text: string) => {
  // The sheet's button wins over a column tab of the same name.
  const all = [...dialog().findAll('button'), ...view.findAll('button')]
  const found = all.find((b) => b.text() === text)
  if (!found) throw new Error(`no button "${text}" in: ${view.text()}`)
  return found
}
const has = (text: string): boolean => view.findAll('button').some((b) => b.text() === text)
const field = <T extends Element = HTMLInputElement>(label: string) => {
  const found = view.findAll('label').find((l) => l.text() === label)
  return view.get<T>(`[id="${found?.attributes('for')}"]`)
}

async function tap(text: string): Promise<void> {
  await button(text).trigger('click')
  await flushPromises()
}

async function openCard(): Promise<void> {
  await view.get('li button').trigger('click')
  await flushPromises()
}

async function closeSheet(): Promise<void> {
  await view.get('button[aria-label="Close"]').trigger('click')
  await flushPromises()
}

async function save(): Promise<void> {
  await view.get('dialog form[id]').trigger('submit')
  await flushPromises()
}

function asMember(role: string): void {
  db.tables.project_members = [makeMember('u1', 'Ann', role)]
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  db.reset()
  db.tables.projects = [{ ...makeProject() }]
  asMember('owner')
  vi.mocked(getMe).mockResolvedValue({
    id: 'u1',
    email: null,
    display_name: 'Ann',
    avatar_url: null,
    timezone: 'UTC',
  })
  db.tables.board_columns = [
    makeColumn(),
    makeColumn({ id: 'review', name: 'Review', category: 'pending_approval', position: 2 }),
    makeColumn({ id: 'done', name: 'Done', category: 'done', position: 3 }),
  ]
  db.tables.cards = [{ ...makeFullCard({ body_md: 'See **this**' }) }]
  Object.assign(useAuthStore(), { session: { user: { id: 'u1' } } })
})

describe('opening a card', () => {
  it('opens from a tap, adds ?card= and renders the notes; Back closes it', async () => {
    await visit()
    await openCard()
    expect(router.currentRoute.value.query.card).toBe(CARD_ID)
    expect(field('Title').element.value).toBe('Fix the gate')
    await vi.waitFor(() => expect(dialog().find('.card-notes strong').text()).toBe('this'))
    router.back()
    await flushPromises()
    expect(isOpen()).toBe(false)
  })

  it('steps back once, however many times it is told to close', async () => {
    window.history.replaceState(null, '', '/')
    await visit(BOARD, createWebHistory())
    await router.push('/projects')
    await router.push(BOARD)
    await flushPromises()
    await openCard()
    const back = vi.spyOn(router, 'back')
    const close = view.get('button[aria-label="Close"]')
    void close.trigger('click')
    void close.trigger('click')
    await vi.waitFor(() => expect(isOpen()).toBe(false))
    expect(back).toHaveBeenCalledTimes(1)
    expect(router.currentRoute.value.fullPath).toBe(BOARD)
  })

  it('opens from a deep link, and closing removes the query', async () => {
    await visit(`${BOARD}?card=${CARD_ID}`)
    expect(isOpen()).toBe(true)
    await closeSheet()
    expect(router.currentRoute.value.fullPath).toBe(BOARD)
    expect(isOpen()).toBe(false)
  })

  it.each(['nope', '55555555-5555-4555-8555-555555555555'])(
    'says so for the unknown card %s',
    async (id) => {
      await visit(`${BOARD}?card=${id}`)
      expect(dialog().text()).toContain('This card doesn’t exist')
      expect(dialog().find('input').exists()).toBe(false)
    },
  )

  it('shows an error with Retry when the card cannot be read', async () => {
    db.intercept = (request) =>
      request.isSingle && request.table === 'cards'
        ? Promise.resolve({ data: null, error: new Error('down'), count: null })
        : null
    await visit(`${BOARD}?card=${CARD_ID}`)
    expect(dialog().text()).toContain('Could not load this card')
    db.intercept = null
    await tap('Retry')
    expect(field('Title').element.value).toBe('Fix the gate')
  })
})

describe('editing', () => {
  it('saves only what changed, on the version that was opened', async () => {
    vi.mocked(updateCard).mockResolvedValue(makeFullCard({ title: 'Fence', version: 2 }))
    await visit()
    await openCard()
    expect(button('Save').attributes('disabled')).toBeDefined()
    await field('Title').setValue('Fence')
    await save()
    expect(updateCard).toHaveBeenCalledWith(CARD_ID, { title: 'Fence', version: 1 })
    expect(dialog().text()).toContain('Saved.')
    expect(view.get('li').text()).toContain('Fence')
  })

  it('keeps typed text on a conflict, says what changed and saves on the new version', async () => {
    vi.mocked(updateCard).mockRejectedValueOnce(conflict)
    await visit()
    await openCard()
    await field('Title').setValue('My title')
    db.tables.cards = [
      {
        ...makeFullCard({ title: 'Their title', body_md: 'See **this**', priority: 3, version: 2 }),
      },
    ]
    await save()
    const alert = dialog().get('[role="alert"]').text()
    expect(alert).toContain('changed somewhere else')
    expect(alert).toContain('Title is now “Their title”.')
    expect(alert).toContain('Priority is now High.')
    expect(field('Title').element.value).toBe('My title')
    expect(updateCard).toHaveBeenCalledTimes(1)

    vi.mocked(updateCard).mockResolvedValue(makeFullCard({ title: 'My title', version: 3 }))
    await save()
    expect(updateCard).toHaveBeenLastCalledWith(CARD_ID, { title: 'My title', version: 2 })
  })

  it('rolls back a failed save and says so, keeping the text in the form', async () => {
    vi.mocked(updateCard).mockRejectedValue(new ApiError(0, 'Network error'))
    await visit()
    await openCard()
    await field('Title').setValue('Fence')
    await save()
    expect(dialog().get('[role="alert"]').text()).toContain('may not have been saved')
    expect(view.get('li').text()).toContain('Fix the gate')
    expect(field('Title').element.value).toBe('Fence')
  })

  it('moves through "Move to…", which returns to the card', async () => {
    vi.mocked(updateCard).mockResolvedValue(makeFullCard({ column_id: 'review', version: 2 }))
    await visit()
    await openCard()
    await tap('Move to…')
    expect(button('To do✓ Current').attributes('disabled')).toBeDefined()
    await tap('Review')
    expect(updateCard).toHaveBeenCalledWith(CARD_ID, { column_id: 'review', version: 1 })
    expect(dialog().get('h2').text()).toBe('Card')
    expect(dialog().text()).toContain('In Review')
  })

  it('closing "Move to…" goes back to the card', async () => {
    await visit()
    await openCard()
    await tap('Move to…')
    await closeSheet()
    expect(isOpen()).toBe(true)
    expect(dialog().get('h2').text()).toBe('Card')
  })
})

describe('unsaved changes', () => {
  async function typeSomething(): Promise<void> {
    await visit()
    await openCard()
    await field('Title').setValue('Half typed')
  }

  it.each([
    ['the close button', closeSheet],
    [
      'Esc',
      async () => {
        dialog().element.dispatchEvent(new Event('cancel', { cancelable: true }))
        await flushPromises()
      },
    ],
    [
      'Back',
      async () => {
        router.back()
        await flushPromises()
      },
    ],
    [
      'leaving the board',
      async () => {
        await router.push('/projects')
        await flushPromises()
      },
    ],
  ])('asks before closing with %s, and Keep editing keeps the text', async (_name, close) => {
    await typeSomething()
    await close()
    expect(dialog().text()).toContain('Discard unsaved changes?')
    expect(isOpen()).toBe(true)
    await tap('Keep editing')
    expect(field('Title').element.value).toBe('Half typed')
    expect(router.currentRoute.value.query.card).toBe(CARD_ID)
  })

  it('closes on Discard, and opens clean again', async () => {
    await typeSomething()
    await closeSheet()
    await tap('Discard')
    expect(isOpen()).toBe(false)
    expect(router.currentRoute.value.fullPath).toBe(BOARD)
    await openCard()
    expect(field('Title').element.value).toBe('Fix the gate')
  })

  it('closes a clean sheet without asking', async () => {
    await visit()
    await openCard()
    await closeSheet()
    expect(isOpen()).toBe(false)
  })
})

describe('adding a card', () => {
  const input = () => dialog().get<HTMLInputElement>('input')
  const submit = async (): Promise<void> => {
    await dialog().get('form').trigger('submit')
    await flushPromises()
  }

  it('adds on Enter and stays open for the next, ignoring an empty title', async () => {
    vi.mocked(createCard).mockResolvedValue(makeFullCard({ id: 'n', title: 'Milk' }))
    await visit()
    await tap('+ Add card to To do')
    await submit()
    expect(createCard).not.toHaveBeenCalled()
    await input().setValue('  Milk ')
    await submit()
    expect(createCard).toHaveBeenCalledWith(PROJECT_ID, { title: 'Milk', column_id: 'todo' })
    expect(isOpen()).toBe(true)
    expect(input().element.value).toBe('')
    expect(view.get('ul').text()).toContain('Milk')
  })

  it('says when adding failed and gives the title back', async () => {
    vi.mocked(createCard).mockRejectedValue(new ApiError(0, 'Network error'))
    await visit()
    await tap('+ Add card to To do')
    await input().setValue('Milk')
    await submit()
    expect(dialog().get('[role="alert"]').text()).toContain('Could not add “Milk”')
    expect(input().element.value).toBe('Milk')
    expect(view.get('ul').text()).not.toContain('Milk')
  })
})

describe('what the role and the server allow', () => {
  it('lets a viewer read only', async () => {
    asMember('viewer')
    await visit()
    expect(has('+ Add card to To do')).toBe(false)
    await openCard()
    expect(field('Title').attributes('readonly')).toBeDefined()
    expect(button('Move to…').attributes('disabled')).toBeDefined()
    expect(button('Complete').attributes('disabled')).toBeDefined()
    expect(dialog().text()).toContain('not edit it')
  })

  it.each([
    ['editor', true],
    ['approver', false],
  ])('handles a card pending approval for an %s', async (role, isEditor) => {
    asMember(role)
    db.tables.cards = [{ ...makeFullCard({ column_id: 'review' }) }]
    await visit()
    await openCard()
    expect(button('Complete').attributes('disabled') !== undefined).toBe(isEditor)
    expect(button('Move to…').attributes('disabled') !== undefined).toBe(isEditor)
    expect(field('Title').attributes('readonly') !== undefined).toBe(!isEditor)
    if (isEditor) expect(dialog().text()).toContain('Only an approver or owner')
  })

  it('pauses every editing control while the server is unreachable, and says why', async () => {
    await visit()
    useServerStatusStore().report('offline')
    await flushPromises()
    expect(button('+ Add card to To do').attributes('disabled')).toBeDefined()
    await openCard()
    for (const name of ['Move to…', 'Complete', 'Save']) {
      expect(button(name).attributes('disabled')).toBeDefined()
    }
    expect(dialog().text()).toContain('Changes paused: the server is unreachable.')
    expect(field('Title').element.value).toBe('Fix the gate')
  })
})
