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

import { ApiError, completeCard, createCard, getMe, updateCard } from '@/api/client'
import { useBoardStore } from '@/stores/board'
import { SLOW_SAVE_MS } from '@/stores/cardWrites'
import type { Card } from '@/api/types'
import BoardView from '@/views/BoardView.vue'
import FailureCentre from '@/views/FailureCentre.vue'
import { useAuthStore } from '@/stores/auth'
import { useFailuresStore } from '@/stores/failures'
import { useServerStatusStore } from '@/stores/serverStatus'
import {
  CARD_ID,
  makeColumn,
  makeFullCard,
  makeMember,
  makeProject,
  OTHER_PROJECT_ID,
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
  view = mount(defineComponent({ render: () => [h(FailureCentre), h(RouterView)] }), {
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
    expect(createCard).toHaveBeenCalledWith(PROJECT_ID, {
      id: expect.any(String),
      title: 'Milk',
      column_id: 'todo',
    })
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

interface Call {
  resolve: (card: Card) => void
  reject: (error: unknown) => void
}

/** Holds every call of a client function until the test settles it. */
function hold(fn: typeof updateCard | typeof createCard | typeof completeCard): Call[] {
  const calls: Call[] = []
  vi.mocked(fn).mockImplementation(
    () => new Promise<Card>((resolve, reject) => calls.push({ resolve, reject })),
  )
  return calls
}

async function settle(run: () => void): Promise<void> {
  run()
  await flushPromises()
}

/** Somebody else's change, as the next read will see it. */
function theirs(changes: Partial<Card>): void {
  db.tables.cards = [{ ...makeFullCard({ body_md: 'See **this**', version: 2, ...changes }) }]
}

const alertText = (): string =>
  dialog()
    .findAll('[role="alert"]')
    .map((alert) => alert.text())
    .join(' ')
const notesBox = () => field<HTMLTextAreaElement>('Notes')

async function typeNotes(text: string): Promise<void> {
  if (has('Edit notes')) await tap('Edit notes')
  await notesBox().setValue(text)
}

async function closeAndDiscard(): Promise<void> {
  await closeSheet()
  if (has('Discard')) await tap('Discard')
}

describe("others' changes stay until saved or discarded", () => {
  async function conflictThenComplete(): Promise<void> {
    const saves = hold(updateCard)
    const completions = hold(completeCard)
    await visit()
    await openCard()
    await field('Title').setValue('Mine')
    await typeNotes('my notes')
    theirs({ title: 'Theirs, call before 5pm', body_md: 'their notes' })
    await save()
    await tap('Complete')
    await settle(() => saves[0]?.reject(conflict))
    await settle(() => completions[0]?.reject(conflict))
  }

  it('keeps the explanation and their notes when a queued write conflicts too', async () => {
    await conflictThenComplete()
    expect(alertText()).toContain('Title is now “Theirs, call before 5pm”.')
    expect(alertText()).toContain('Notes were edited.')
    expect(alertText()).toContain('Your text is kept.')
    await vi.waitFor(() => expect(dialog().get('details[open]').text()).toContain('their notes'))
    expect(notesBox().element.value).toBe('my notes')
  })

  it('keeps it through a later move, adding what else changed', async () => {
    vi.mocked(updateCard).mockRejectedValueOnce(conflict)
    await visit()
    await openCard()
    await field('Title').setValue('Mine')
    theirs({ title: 'Theirs' })
    await save()
    vi.mocked(updateCard).mockRejectedValueOnce(conflict)
    theirs({ title: 'Theirs', priority: 3, version: 3 })
    await tap('Move to…')
    await tap('Review')
    expect(alertText()).toContain('Title is now “Theirs”.')
    expect(alertText()).toContain('Priority is now High.')
    vi.mocked(updateCard).mockResolvedValueOnce(
      makeFullCard({ title: 'Theirs', priority: 3, column_id: 'review', version: 4 }),
    )
    await tap('Move to…')
    await tap('Done')
    expect(alertText()).toContain('Title is now “Theirs”.')
  })

  it.each(['Move', 'Complete'])('shows their notes after a refused %s', async (action) => {
    vi.mocked(updateCard).mockRejectedValue(conflict)
    vi.mocked(completeCard).mockRejectedValue(conflict)
    await visit()
    await openCard()
    await typeNotes('my notes')
    theirs({ body_md: 'their notes' })
    if (action === 'Move') {
      await tap('Move to…')
      await tap('Review')
    } else await tap('Complete')
    await vi.waitFor(() => expect(dialog().get('details').text()).toContain('their notes'))
    expect(alertText()).toContain('Your text is kept.')
  })

  it.each([
    [
      'a save',
      async () => {
        vi.mocked(updateCard).mockResolvedValue(makeFullCard({ title: 'Mine', version: 3 }))
        await save()
      },
    ],
    [
      'discarding',
      async () => {
        await closeAndDiscard()
        await openCard()
      },
    ],
  ])('clears them after %s', async (_name, resolve) => {
    await conflictThenComplete()
    await resolve()
    expect(alertText()).toBe('')
  })
})

describe('a save that is on its way', () => {
  async function saving(): Promise<Call[]> {
    const calls = hold(updateCard)
    await visit()
    await openCard()
    await field('Title').setValue('Sent')
    await save()
    return calls
  }

  it('closes without asking', async () => {
    await saving()
    await closeSheet()
    expect(isOpen()).toBe(false)
  })

  it('asks about text typed since, and stops asking once that is undone', async () => {
    await saving()
    await field('Title').setValue('Sent and more')
    await closeSheet()
    expect(dialog().text()).toContain('Discard unsaved changes?')
    await field('Title').setValue('Sent')
    expect(dialog().text()).not.toContain('Discard unsaved changes?')
  })

  it('stops asking when the answer leaves nothing unsaved', async () => {
    const calls = await saving()
    const box = dialog().get<HTMLInputElement>('input[type="checkbox"]')
    await box.setValue(true)
    await closeSheet()
    await settle(() =>
      calls[0]?.resolve(makeFullCard({ title: 'Sent', critical: true, version: 2 })),
    )
    expect(dialog().text()).not.toContain('Discard unsaved changes?')
  })

  it('does not put back a change undone while it was saving', async () => {
    const calls = hold(updateCard)
    await visit()
    await openCard()
    const box = dialog().get<HTMLInputElement>('input[type="checkbox"]')
    await box.setValue(true)
    await save()
    await box.setValue(false)
    await settle(() => calls[0]?.resolve(makeFullCard({ critical: true, version: 2 })))
    expect(box.element.checked).toBe(false)
    expect(button('Save').attributes('disabled')).toBeUndefined()
  })

  it('hands the text back when it fails after the sheet was closed', async () => {
    const calls = await saving()
    await closeSheet()
    await settle(() => calls[0]?.reject(new ApiError(0, 'Network error')))
    expect(view.text()).toContain('“Fix the gate” was not saved.')
    expect(view.text()).toContain('Sent')
    await tap('Open card')
    expect(field('Title').element.value).toBe('Sent')
    expect(alertText()).toContain('may not have been saved')
    expect(view.text()).not.toContain('Open card')
  })

  it('hands the text back to the card when it is open again', async () => {
    const calls = await saving()
    await closeSheet()
    await openCard()
    await settle(() => calls[0]?.reject(new ApiError(0, 'Network error')))
    expect(field('Title').element.value).toBe('Sent')
    expect(alertText()).toContain('may not have been saved')
  })

  it('still hands it back after the board was left and opened again', async () => {
    const calls = await saving()
    await closeSheet()
    await router.push('/projects')
    await flushPromises()
    await settle(() => calls[0]?.reject(new ApiError(0, 'Network error')))
    await router.push(BOARD)
    await flushPromises()
    expect(view.text()).toContain('was not saved')
  })

  it('says nothing when the lost answer was for a save that landed', async () => {
    const calls = await saving()
    await closeSheet()
    theirs({ title: 'Sent' })
    await settle(() => calls[0]?.reject(new ApiError(0, 'Network error')))
    expect(view.text()).not.toContain('was not saved')
  })

  it('counts a lost answer as saved when the card has what was sent', async () => {
    const calls = await saving()
    theirs({ title: 'Sent' })
    await settle(() => calls[0]?.reject(new ApiError(0, 'Network error')))
    expect(dialog().text()).toContain('Saved.')
    expect(alertText()).toBe('')
  })

  it('shows it on the board once it is slow', async () => {
    const calls = hold(updateCard)
    await visit()
    await openCard()
    await field('Title').setValue('Slow')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await view.get('dialog form[id]').trigger('submit')
    await vi.advanceTimersByTimeAsync(SLOW_SAVE_MS)
    vi.useRealTimers()
    expect(view.text()).toContain('Saving changes…')
    expect(view.get('li').text()).toContain('Saving…')
    await settle(() => calls[0]?.resolve(makeFullCard({ title: 'Slow', version: 2 })))
    expect(view.text()).not.toContain('Saving changes…')
  })
})

describe('reopening a card while its save is on its way', () => {
  async function reopened(): Promise<Call[]> {
    const calls = hold(updateCard)
    await visit()
    await openCard()
    await typeNotes('line one\nMY PARAGRAPH')
    await save()
    await closeSheet()
    await openCard()
    return calls
  }
  const landed = (): Card => {
    theirs({ body_md: 'line one\nMY PARAGRAPH' })
    return makeFullCard({ body_md: 'line one\nMY PARAGRAPH', version: 2 })
  }

  it('shows the saved text once it lands', async () => {
    const calls = await reopened()
    const card = landed()
    await settle(() => calls[0]?.resolve(card))
    await tap('Edit notes')
    expect(notesBox().element.value).toBe('line one\nMY PARAGRAPH')
    expect(alertText()).toBe('')
  })

  it('shows it before text typed meanwhile can replace it', async () => {
    const calls = await reopened()
    await typeNotes('second thought')
    const card = landed()
    await settle(() => calls[0]?.resolve(card))
    expect(alertText()).toContain('This card changed after you opened it.')
    await vi.waitFor(() => expect(dialog().get('details').text()).toContain('MY PARAGRAPH'))
    expect(notesBox().element.value).toBe('second thought')
  })

  it('does not save over it on the version that was read before it', async () => {
    const calls = await reopened()
    await typeNotes('second thought')
    await save()
    const card = landed()
    await settle(() => calls[0]?.resolve(card))
    expect(updateCard).toHaveBeenLastCalledWith(CARD_ID, {
      body_md: 'second thought',
      version: 1,
    })
  })
})

describe('late and unexpected answers', () => {
  it("keeps one card's late answer out of another card's sheet", async () => {
    const calls = hold(updateCard)
    const other = '77777777-7777-4777-8777-777777777777'
    db.tables.cards?.push({ ...makeFullCard({ id: other, title: 'Other card', position: 2 }) })
    await visit()
    await openCard()
    await field('Title').setValue('Sent')
    await save()
    await closeSheet()
    await view.findAll('li button')[1]?.trigger('click')
    await flushPromises()
    await settle(() => calls[0]?.resolve(makeFullCard({ title: 'Sent', version: 2 })))
    expect(field('Title').element.value).toBe('Other card')
    expect(dialog().text()).not.toContain('Saved.')
  })

  it('says what others had changed when completing a card that was already done', async () => {
    vi.mocked(completeCard).mockResolvedValue(
      makeFullCard({ column_id: 'done', title: 'Renamed by them', version: 4 }),
    )
    await visit()
    await openCard()
    await tap('Complete')
    expect(dialog().get('[role="status"]').text()).toBe('Completed.')
    expect(alertText()).toContain('Title is now “Renamed by them”.')
  })

  it('keeps the typed text readable when access to the board is lost', async () => {
    vi.mocked(updateCard).mockRejectedValue(new ApiError(404, 'no', { code: 'not_found' }))
    await visit()
    await openCard()
    await field('Title').setValue('Do not lose me')
    db.tables.projects = []
    db.tables.cards = []
    await save()
    await useBoardStore().load(PROJECT_ID)
    await flushPromises()
    expect(field('Title').element.value).toBe('Do not lose me')
    expect(field('Title').attributes('readonly')).toBeDefined()
    expect(dialog().text()).toContain('You no longer have access to this board.')
    expect(dialog().text()).not.toContain('Your role does not allow')
    expect(dialog().text()).not.toContain('no Done column')
  })

  it('can still be closed after a step back was refused', async () => {
    window.history.replaceState(null, '', '/')
    await visit(BOARD, createWebHistory())
    await openCard()
    const back = vi.spyOn(router, 'back')
    // Text typed between the tap on close and the step back makes the guard refuse it.
    const close = view.get('button[aria-label="Close"]')
    void close.trigger('click')
    await field('Title').setValue('Typed just then')
    await vi.waitFor(() => expect(dialog().text()).toContain('Discard unsaved changes?'))
    // The refused step is put back a moment later; under load it can still be on its way.
    await vi.waitFor(() => expect(window.location.search).toContain('card='))
    await tap('Discard')
    await vi.waitFor(() => expect(isOpen()).toBe(false))
    expect(back).toHaveBeenCalledTimes(2)
  })

  it('keeps the due time while the date is retyped through an invalid value', async () => {
    theirs({ due_at: '2027-01-31T15:00:00Z', version: 1 })
    await visit()
    await openCard()
    await field('Due date').setValue('')
    await field('Due date').setValue('2027-02-15')
    expect(field('Due time (optional)').element.value).toBe('15:00')
  })
})

describe('retrying an add', () => {
  const input = () => dialog().get<HTMLInputElement>('input')
  const submit = async (): Promise<void> => {
    await dialog().get('form').trigger('submit')
    await flushPromises()
  }
  const sentIds = (): unknown[] => vi.mocked(createCard).mock.calls.map(([, body]) => body.id)

  async function addTwice(error: ApiError): Promise<unknown[]> {
    vi.mocked(createCard).mockRejectedValue(error)
    await visit()
    await tap('+ Add card to To do')
    await input().setValue('Milk')
    await submit()
    await submit()
    return sentIds()
  }

  it('goes out under the same id, even after the form was closed', async () => {
    const [first, second] = await addTwice(new ApiError(0, 'Network error'))
    expect(second).toBe(first)
    await closeAndDiscard()
    await tap('+ Add card to To do')
    await input().setValue('Milk')
    await submit()
    expect(sentIds()[2]).toBe(first)
  })

  it('takes a new id when the server will not have that one', async () => {
    const [first, second] = await addTwice(new ApiError(409, 'no', { code: 'id_unavailable' }))
    expect(second).not.toBe(first)
  })
})

describe('smaller rules of the sheet', () => {
  it('does not send an empty title', async () => {
    await visit()
    await openCard()
    await field('Title').setValue('  ')
    await save()
    expect(updateCard).not.toHaveBeenCalled()
    expect(alertText()).toContain('A title is needed.')
  })

  it('drops what a save has resolved, so a later failure does not repeat it', async () => {
    vi.mocked(updateCard).mockRejectedValueOnce(conflict)
    await visit()
    await openCard()
    await field('Title').setValue('Mine')
    theirs({ title: 'Theirs' })
    await save()
    vi.mocked(updateCard).mockResolvedValueOnce(makeFullCard({ title: 'Mine', version: 3 }))
    await save()
    vi.mocked(updateCard).mockRejectedValueOnce(new ApiError(503, 'busy'))
    await field('Title').setValue('Again')
    await save()
    expect(alertText()).toContain('The server is having trouble.')
    expect(alertText()).not.toContain('Theirs')
  })

  it('never goes back to an older copy that arrives late', async () => {
    const calls = hold(updateCard)
    await visit()
    await openCard()
    await typeNotes('earlier')
    await save()
    await closeSheet()
    await openCard()
    await field('Title').setValue('Mine')
    await save()
    // The earlier save lands; the read that follows it is slow to come back.
    theirs({ body_md: 'earlier' })
    let release = (): void => undefined
    db.intercept = (request) => {
      if (request.table !== 'cards' || !request.isSingle) return null
      db.intercept = null
      const stale = db.answer(request)
      return new Promise((resolve) => (release = () => resolve(stale)))
    }
    await settle(() => calls[0]?.resolve(makeFullCard({ body_md: 'earlier', version: 2 })))
    theirs({ body_md: 'earlier', priority: 3, version: 3 })
    await settle(() => calls[1]?.reject(conflict))
    await settle(release)
    expect(field<HTMLSelectElement>('Priority').element.value).toBe('3')
  })

  it('keeps the text when the board is left with a save still on its way', async () => {
    const calls = hold(updateCard)
    await visit()
    await openCard()
    await field('Title').setValue('Sent')
    await save()
    await router.push('/projects')
    await flushPromises()
    await settle(() => calls[0]?.reject(new ApiError(0, 'Network error')))
    await router.push(BOARD)
    await flushPromises()
    expect(view.text()).toContain('was not saved')
  })

  it('stops counting a save as sent once it has been refused', async () => {
    vi.mocked(updateCard).mockRejectedValue(new ApiError(503, 'busy'))
    await visit()
    await openCard()
    await field('Title').setValue('Unsent')
    await save()
    await closeSheet()
    expect(dialog().text()).toContain('Discard unsaved changes?')
  })

  it('stops counting a save as sent once it has been saved', async () => {
    vi.mocked(updateCard).mockResolvedValue(makeFullCard({ title: 'One', version: 2 }))
    await visit()
    await openCard()
    await field('Title').setValue('One')
    await save()
    await field('Title').setValue('Two')
    await closeSheet()
    expect(dialog().text()).toContain('Discard unsaved changes?')
  })

  it('compares with what was sent even after a move answered in between', async () => {
    const completions = hold(completeCard)
    hold(updateCard)
    await visit()
    await openCard()
    await tap('Complete')
    await field('Title').setValue('Sent')
    await save()
    await settle(() => completions[0]?.resolve(makeFullCard({ column_id: 'done', version: 2 })))
    await closeSheet()
    expect(isOpen()).toBe(false)
  })

  it('shows the due date in the timezone that arrives after the card', async () => {
    let arrive = (): void => undefined
    vi.mocked(getMe).mockReturnValue(
      new Promise((resolve) => {
        arrive = () =>
          resolve({
            id: 'u1',
            email: null,
            display_name: 'Ann',
            avatar_url: null,
            timezone: 'Asia/Tokyo',
          })
      }),
    )
    theirs({ due_at: '2027-01-31T15:00:00Z', version: 1 })
    await visit()
    await openCard()
    await settle(arrive)
    expect(field('Due date').element.value).toBe('2027-02-01')
    expect(button('Save').attributes('disabled')).toBeDefined()
  })
})

describe('versions and leftovers', () => {
  async function actOnSheet(action: string, version: number): Promise<void> {
    if (action === 'Move') {
      await tap('Move to…')
      await tap('Review')
      expect(updateCard).toHaveBeenCalledWith(CARD_ID, { column_id: 'review', version })
    } else {
      await tap('Complete')
      expect(completeCard).toHaveBeenCalledWith(CARD_ID, version)
    }
  }

  it.each(['Move', 'Complete'])(
    "sends the sheet's %s on the version the typed form is based on, not the board's",
    async (action) => {
      const moves = hold(updateCard)
      const completions = hold(completeCard)
      await visit()
      await openCard()
      await field('Title').setValue('Mine')
      theirs({ title: 'Theirs' })
      await useBoardStore().load(PROJECT_ID)
      await actOnSheet(action, 1)
      expect(moves.length + completions.length).toBe(1)
    },
  )

  it.each(['Move', 'Complete'])(
    'takes a newer card into an untouched form, and sends its %s on what it then shows',
    async (action) => {
      const moves = hold(updateCard)
      const completions = hold(completeCard)
      await visit()
      await openCard()
      theirs({ title: 'Theirs' })
      await useBoardStore().load(PROJECT_ID)
      await flushPromises()
      expect(field('Title').element.value).toBe('Theirs')
      await actOnSheet(action, 2)
      expect(moves.length + completions.length).toBe(1)
    },
  )

  it('is not left dirty by a time the server moved past a clock change', async () => {
    vi.mocked(getMe).mockResolvedValue({
      id: 'u1',
      email: null,
      display_name: 'Ann',
      avatar_url: null,
      timezone: 'America/Chicago',
    })
    vi.mocked(updateCard).mockResolvedValue(
      makeFullCard({ due_at: '2027-03-14T08:30:00+00:00', version: 2 }),
    )
    await visit()
    await openCard()
    await field('Due date').setValue('2027-03-14')
    await field('Due time (optional)').setValue('02:30')
    await save()
    expect(field('Due time (optional)').element.value).toBe('03:30')
    await closeSheet()
    expect(isOpen()).toBe(false)
  })

  it('does not read a card again for a sheet that has closed', async () => {
    const calls = hold(updateCard)
    await visit()
    await openCard()
    await field('Title').setValue('Sent')
    await save()
    await closeSheet()
    await openCard()
    await closeSheet()
    let reads = 0
    db.intercept = (request) => {
      if (request.table === 'cards' && request.isSingle) reads += 1
      return null
    }
    await settle(() => calls[0]?.resolve(makeFullCard({ title: 'Sent', version: 2 })))
    expect(reads).toBe(0)
  })
})

it('still says a save failed after a later completion goes through', async () => {
  vi.mocked(updateCard).mockRejectedValue(new ApiError(0, 'Network error'))
  vi.mocked(completeCard).mockResolvedValue(makeFullCard({ column_id: 'done', version: 2 }))
  await visit()
  await openCard()
  await field('Title').setValue('Unsent')
  await save()
  useServerStatusStore().report('online')
  await flushPromises()
  await tap('Complete')
  expect(alertText()).toContain('may not have been saved')
  expect(field('Title').element.value).toBe('Unsent')
})

describe('what fails out of sight', () => {
  const offline = new ApiError(0, 'Network error')
  const kept = () => useFailuresStore().list
  const notices = (): string =>
    view
      .findAll('section[aria-label="Not saved"] li > p')
      .map((line) => line.text())
      .join(' ')
  const sentIds = () => vi.mocked(createCard).mock.calls.map(([, body]) => body.id)

  it.each([
    ['completion', 'Could not complete “Fix the gate”.'],
    ['move', 'Could not move “Fix the gate”.'],
  ])('keeps a %s that fails after the sheet was closed', async (write, said) => {
    const calls = hold(write === 'move' ? updateCard : completeCard)
    await visit()
    await openCard()
    if (write === 'move') {
      await tap('Move to…')
      await tap('Review')
    } else await tap('Complete')
    await closeSheet()
    await settle(() => calls[0]?.reject(offline))
    expect(notices()).toContain(said)
    // Opening a card is not the same as having read it.
    await openCard()
    await closeSheet()
    expect(kept()).toHaveLength(1)
    await tap('Open card')
    expect(router.currentRoute.value.query.card).toBe(CARD_ID)
  })

  async function addAndClose(title: string): Promise<void> {
    await view.get('section[aria-labelledby] > button').trigger('click')
    await flushPromises()
    await view.get('dialog form input').setValue(title)
    await view.get('dialog form').trigger('submit')
    await flushPromises()
  }

  it('keeps an add that fails after the sheet was closed, and tries it again as it was', async () => {
    const calls = hold(createCard)
    await visit()
    await addAndClose('Buy insulin')
    await closeSheet()
    await settle(() => calls[0]?.reject(offline))
    expect(notices()).toContain('Could not add “Buy insulin”.')
    await tap('Try again')
    expect(sentIds()).toHaveLength(2)
    expect(sentIds()[1]).toBe(sentIds()[0])
    await settle(() => calls[1]?.resolve(makeFullCard({ id: sentIds()[0]!, title: 'Buy insulin' })))
    expect(kept()).toEqual([])
  })

  it('keeps an add that fails after the board was left with its form open', async () => {
    const calls = hold(createCard)
    await visit()
    await addAndClose('Buy insulin')
    await router.push('/projects')
    await flushPromises()
    await settle(() => calls[0]?.reject(offline))
    expect(kept()).toMatchObject([{ kind: 'add', title: 'Buy insulin' }])
  })

  it('takes a kept add over when its title is typed again, under the same id', async () => {
    const calls = hold(createCard)
    await visit()
    await addAndClose('Buy insulin')
    await closeSheet()
    await settle(() => calls[0]?.reject(offline))
    await addAndClose('Buy insulin')
    expect(sentIds()[1]).toBe(sentIds()[0])
    expect(kept()).toEqual([])
  })

  it('shows what others changed when a move finds the card already there', async () => {
    vi.mocked(updateCard).mockRejectedValue(conflict)
    await visit()
    await openCard()
    await field('Title').setValue('Mine')
    theirs({ column_id: 'review', title: 'Theirs', body_md: 'Their notes' })
    await tap('Move to…')
    await tap('Review')
    expect(dialog().get('[role="status"]').text()).toBe('Moved.')
    expect(alertText()).toContain('This card was changed somewhere else.')
    expect(alertText()).toContain('Title is now “Theirs”.')
    expect(alertText()).toContain('Notes were edited.')
    // The move is what was asked for, so it is nobody else's news.
    expect(alertText()).not.toContain('Moved to')
    expect(field('Title').element.value).toBe('Mine')
  })

  it('shows their notes when typed ones would replace them after a move', async () => {
    vi.mocked(updateCard).mockRejectedValue(conflict)
    await visit()
    await openCard()
    await typeNotes('My notes')
    theirs({ column_id: 'review', body_md: 'Their notes' })
    await tap('Move to…')
    await tap('Review')
    await vi.waitFor(() => expect(alertText()).toContain('Their notes'))
  })

  it('says that the card was moved when a save finds its text already there', async () => {
    vi.mocked(updateCard).mockRejectedValue(offline)
    await visit()
    await openCard()
    await field('Title').setValue('Sent')
    theirs({ column_id: 'done', title: 'Sent' })
    await save()
    expect(dialog().text()).toContain('Saved.')
    expect(alertText()).toContain('Moved to Done.')
  })

  it('says nothing about others when a lost answer brings back only the write', async () => {
    vi.mocked(updateCard).mockRejectedValue(offline)
    await visit()
    await openCard()
    theirs({ column_id: 'review' })
    await tap('Move to…')
    await tap('Review')
    expect(dialog().text()).toContain('Moved.')
    expect(alertText()).toBe('')
  })

  /** Saves “Papa saved”, types more, and discards before the answer. */
  async function discardDuringSave(): Promise<Call[]> {
    const calls = hold(updateCard)
    await visit()
    await openCard()
    await field('Title').setValue('Papa saved')
    await save()
    await field('Title').setValue('Papa saved and more')
    await closeAndDiscard()
    return calls
  }

  it('closes on Discard while a save is on its way, going back to what was sent', async () => {
    const calls = await discardDuringSave()
    expect(isOpen()).toBe(false)
    theirs({ title: 'Papa saved' })
    await settle(() => calls[0]?.resolve(makeFullCard({ title: 'Papa saved', version: 2 })))
    await openCard()
    expect(field('Title').element.value).toBe('Papa saved')
    expect(button('Save').attributes('disabled')).toBeDefined()
  })

  it('still keeps the sent text when that save fails after Discard', async () => {
    const calls = await discardDuringSave()
    await settle(() => calls[0]?.reject(offline))
    expect(kept()).toMatchObject([{ kind: 'save', draft: { title: 'Papa saved' } }])
  })

  it('says a save failed while it is asking whether to discard', async () => {
    const calls = hold(updateCard)
    await visit()
    await openCard()
    await field('Title').setValue('Sent')
    await save()
    await field('Title').setValue('Sent and more')
    await closeSheet()
    await settle(() => calls[0]?.reject(offline))
    expect(dialog().text()).toContain('Discard unsaved changes?')
    expect(alertText()).toContain('may not have been saved')
  })
})

describe('the card sheet beyond this board', () => {
  it('asks before another board, even with the same card in the query, takes its place', async () => {
    await visit()
    await openCard()
    await field('Title').setValue('Typed')
    await router.push({ path: `/projects/${OTHER_PROJECT_ID}`, query: { card: CARD_ID } })
    await flushPromises()
    expect(router.currentRoute.value.path).toBe(BOARD)
    expect(dialog().text()).toContain('Discard unsaved changes?')
  })

  it('offers to pin a past calendar event that an old pin no longer carries over', async () => {
    db.tables.cards = [{ ...makeFullCard({ source: 'gcal', start_at: '2020-01-01T10:00:00Z' }) }]
    db.tables.today_items = [{ card_id: CARD_ID, day: '2020-01-01', done_at: null }]
    await visit()
    await openCard()
    expect(has('Pin to Today')).toBe(true)
  })
})
