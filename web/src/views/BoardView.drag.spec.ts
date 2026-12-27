// Tests for dragging cards on the board and for Move up and down. SortableJS needs a real browser,
// so its events are played here by hand: what the board does with them is what is under test.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, type Ref } from 'vue'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import type { UseDraggableOptions } from 'vue-draggable-plus'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
const lists = vi.hoisted((): { el: unknown; options: unknown }[] => [])
vi.mock('@/lib/supabase', () => ({ supabase: db }))
vi.mock('vue-draggable-plus', async () => {
  const vue = await import('vue')
  return {
    useDraggable: (el: unknown, options: unknown) =>
      vue.onMounted(() => lists.push({ el, options })),
  }
})
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  getMe: vi.fn(),
  updateCard: vi.fn(),
  createCard: vi.fn(),
}))

import { ApiError, createCard, getMe, updateCard } from '@/api/client'
import BoardView from '@/views/BoardView.vue'
import FailureCentre from '@/views/FailureCentre.vue'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import { useFailuresStore } from '@/stores/failures'
import { useServerStatusStore } from '@/stores/serverStatus'
import {
  makeColumn,
  makeFullCard,
  makeMember,
  makeProject,
  PROJECT_ID,
} from '@/stores/board.fixtures'
import type { Card, CardChanges } from '@/api/types'

const id = (n: number): string => `0000000${n}-0000-4000-8000-000000000000`
const [A, B, C, D] = [id(1), id(2), id(3), id(4)]
const conflict = new ApiError(409, 'conflict', { code: 'version_conflict' })

let isWide = true
let view: VueWrapper

enableAutoUnmount(afterEach)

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

function row(cardId: string, column: string, position: number, extra: Partial<Card> = {}) {
  return { ...makeFullCard({ id: cardId, column_id: column, position, title: cardId, ...extra }) }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  lists.length = 0
  isWide = true
  db.reset()
  db.tables.projects = [{ ...makeProject() }]
  db.tables.project_members = [makeMember('u1', 'Ann', 'owner')]
  db.tables.board_columns = [
    makeColumn(),
    makeColumn({ id: 'review', name: 'Review', category: 'pending_approval', position: 2 }),
    makeColumn({ id: 'doing', name: 'Doing', category: 'in_progress', position: 3 }),
    makeColumn({ id: 'done', name: 'Done', category: 'done', position: 4 }),
  ]
  db.tables.cards = [
    row(A, 'todo', 1000, { title: 'Alpha', due_at: '2000-01-01T00:00:00Z' }),
    row(B, 'todo', 2000, { title: 'Bravo' }),
    row(C, 'todo', 3000, { title: 'Charlie' }),
    row(D, 'review', 1000, { title: 'Delta' }),
  ]
  vi.mocked(getMe).mockResolvedValue({
    id: 'u1',
    email: null,
    display_name: 'Ann',
    avatar_url: null,
    timezone: 'UTC',
  })
  // The server: applies the change to its row and answers with it.
  vi.mocked(updateCard).mockImplementation((cardId, body) => Promise.resolve(write(cardId, body)))
  vi.stubGlobal('matchMedia', () => ({ matches: isWide }))
  Object.assign(useAuthStore(), { session: { user: { id: 'u1' } } })
})
afterEach(() => vi.unstubAllGlobals())

function stored(cardId: string): Card {
  return db.tables.cards?.find((card) => card.id === cardId) as unknown as Card
}

/** A change on the server, whoever made it. */
function write(cardId: string, body: CardChanges | Partial<Card>): Card {
  const changes: Partial<Card> & { version?: number } = { ...(body as Partial<Card>) }
  delete changes.version
  const next = { ...stored(cardId), ...changes, version: stored(cardId).version + 1 }
  db.tables.cards = (db.tables.cards ?? []).map((card) => (card.id === cardId ? { ...next } : card))
  return next
}

async function refresh(): Promise<void> {
  await useBoardStore().load(PROJECT_ID)
  await flushPromises()
}

async function visit(role = 'owner'): Promise<void> {
  db.tables.project_members = [makeMember('u1', 'Ann', role)]
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/projects/:projectId', component: BoardView, props: true }],
  })
  await router.push(`/projects/${PROJECT_ID}`)
  view = mount(defineComponent({ render: () => [h(FailureCentre), h(RouterView)] }), {
    global: { plugins: [router] },
    attachTo: document.body,
  })
  await flushPromises()
}

const list = (column: string): HTMLElement =>
  view.get<HTMLElement>(`ul[data-column-id="${column}"]`).element
const cardEl = (cardId: string): HTMLElement =>
  view.get<HTMLElement>(`li[data-card-id="${cardId}"]`).element
const shown = (column: string): string[] =>
  Array.from(
    list(column).querySelectorAll('li'),
    (li) => li.querySelector('span')?.textContent ?? '',
  )
const isLocked = (cardId: string): boolean => cardEl(cardId).hasAttribute('data-locked')
const failures = () => useFailuresStore().list.map((failure) => failure.message)

function options(column: string): UseDraggableOptions<unknown> {
  const found = lists.find((entry) => {
    const el = (entry.el as Ref<HTMLElement | null>).value
    return el?.dataset.columnId === column
  })
  if (!found) throw new Error(`no list for ${column}`)
  return (found.options as Ref<UseDraggableOptions<unknown>>).value
}

function accepts(column: string): boolean {
  const group = options(column).group as unknown as { put: () => boolean }
  return group.put()
}

interface Held {
  readonly item: HTMLElement
  readonly from: HTMLElement
  drop: (column: string, index: number, ending?: string) => Promise<void>
  letGo: () => Promise<void>
}

/** Takes a card as SortableJS would: pressed, chosen and, unless `still`, moving. */
async function take(cardId: string, pointerType = 'mouse', still = false): Promise<Held> {
  const item = cardEl(cardId)
  const from = item.parentElement!
  const source = options(from.dataset.columnId!)
  item.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType }))
  source.onChoose!({ item, from } as never)
  if (!still) source.onStart!({} as never)
  await flushPromises()
  return {
    item,
    from,
    async drop(column, index, ending = 'pointerup') {
      const to = list(column)
      const others = Array.from(to.querySelectorAll('li')).filter((li) => li !== item)
      to.insertBefore(item, others[index] ?? null)
      source.onUnchoose!({} as never)
      const originalEvent = new Event(ending)
      source.onEnd!({ item, from, to, newDraggableIndex: index, originalEvent } as never)
      await flushPromises()
    },
    async letGo() {
      source.onUnchoose!({} as never)
      await new Promise((resolve) => setTimeout(resolve))
      await flushPromises()
    },
  }
}

async function drag(cardId: string, column: string, index: number): Promise<void> {
  await (await take(cardId)).drop(column, index)
}

function sent(): unknown[] {
  return vi.mocked(updateCard).mock.calls
}

/** Holds the server's answer until told. */
function holdAnswer() {
  let answer!: (card: Card) => void
  let fail!: (error: unknown) => void
  vi.mocked(updateCard).mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        answer = resolve
        fail = reject
      }),
  )
  return {
    answer: (card: Card) => answer(card),
    fail: (error: unknown) => fail(error),
  }
}

describe('dropping a card', () => {
  it.each([
    ['first', C, 'todo', 0, 0, ['Charlie', 'Alpha', 'Bravo']],
    ['between two cards', C, 'todo', 1, 1500, ['Alpha', 'Charlie', 'Bravo']],
    ['last', A, 'todo', 2, 4000, ['Bravo', 'Charlie', 'Alpha']],
    ['into an empty column', A, 'doing', 0, 1000, ['Alpha']],
    ['above the card of another column', A, 'review', 0, 0, ['Alpha', 'Delta']],
    ['below the card of another column', A, 'review', 1, 2000, ['Delta', 'Alpha']],
  ])('saves it %s', async (_, card, column, index, position, order) => {
    await visit()
    const answer = holdAnswer()
    await drag(card, column, index)
    expect(sent()).toEqual([[card, { column_id: column, position, version: 1 }]])
    expect(shown(column)).toEqual(order)
    answer.answer(write(card, { column_id: column, position }))
    await flushPromises()
    expect(shown(column)).toEqual(order)
    expect(failures()).toEqual([])
  })

  it('announces where the card went', async () => {
    await visit()
    await drag(C, 'todo', 0)
    expect(view.text()).toContain('“Charlie” moved to position 1 of 3 in To do.')
  })

  it('puts the element back where it was before Vue redraws the lists', async () => {
    await visit()
    const before = Array.from(list('todo').childNodes)
    // Not written, so nothing is redrawn: only the putting back can restore the order.
    const held = await take(C)
    await held.drop('todo', 2)
    expect(Array.from(list('todo').childNodes)).toEqual(before)
    await (await take(A)).drop('todo', 0)
    expect(Array.from(list('todo').childNodes)).toEqual(before)
  })

  it('writes nothing when the card is dropped where it was', async () => {
    await visit()
    await drag(B, 'todo', 1)
    expect(sent()).toEqual([])
    expect(shown('todo')).toEqual(['Alpha', 'Bravo', 'Charlie'])
  })

  it('completes a card dropped into Done at once, and reopens one dragged out', async () => {
    await visit()
    expect(cardEl(A).textContent).toContain('Overdue')
    const answer = holdAnswer()
    await drag(A, 'done', 0)
    expect(cardEl(A).textContent).not.toContain('Overdue')
    expect(useBoardStore().findCard(A)?.completed_at).not.toBeNull()
    answer.answer(write(A, { column_id: 'done', completed_at: '2026-01-01T00:00:00Z' }))
    await flushPromises()
    holdAnswer()
    await drag(A, 'todo', 0)
    expect(useBoardStore().findCard(A)?.completed_at).toBeNull()
    expect(cardEl(A).textContent).toContain('Overdue')
  })
})

describe('a drop that fails', () => {
  it('returns the card and says so', async () => {
    await visit()
    vi.mocked(updateCard).mockRejectedValue(new ApiError(503, 'down', null))
    await drag(C, 'doing', 0)
    expect(shown('todo')).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(shown('doing')).toEqual([])
    expect(failures()).toEqual([
      'Could not move “Charlie”. The server is having trouble. Nothing was saved.',
    ])
    expect(view.text()).not.toContain('moved to position')
  })

  it('shows the card where the server has it after a conflict', async () => {
    await visit()
    vi.mocked(updateCard).mockImplementationOnce(() => {
      write(C, { column_id: 'review', position: 5000 })
      return Promise.reject(conflict)
    })
    await drag(C, 'doing', 0)
    expect(shown('review')).toEqual(['Delta', 'Charlie'])
    expect(failures()).toEqual([
      'Could not move “Charlie”. This card was changed somewhere else, so your change was not ' +
        'saved. The card is shown where the server has it.',
    ])
  })

  it('says nothing when only the answer was lost', async () => {
    await visit()
    vi.mocked(updateCard).mockImplementationOnce((cardId, body) => {
      write(cardId, body)
      return Promise.reject(new ApiError(0, 'timeout', null))
    })
    await drag(C, 'doing', 0)
    expect(shown('doing')).toEqual(['Charlie'])
    expect(failures()).toEqual([])
  })

  it('is still reported when the board has been left', async () => {
    await visit()
    const answer = holdAnswer()
    await drag(C, 'doing', 0)
    view.unmount()
    answer.fail(new ApiError(503, 'down', null))
    await flushPromises()
    expect(failures()).toHaveLength(1)
  })
})

describe('changes while a card is held', () => {
  it('holds the lists still, then shows what arrived', async () => {
    await visit()
    const held = await take(C)
    write(B, { title: 'Renamed', position: 500 })
    await refresh()
    expect(shown('todo')).toEqual(['Alpha', 'Bravo', 'Charlie'])
    await held.letGo()
    expect(shown('todo')).toEqual(['Renamed', 'Alpha', 'Charlie'])
  })

  it('drops the card after the one it was put under, past a card that arrived', async () => {
    await visit()
    const held = await take(C)
    db.tables.cards = [...db.tables.cards!, row(id(5), 'todo', 1500, { title: 'New' })]
    await refresh()
    await held.drop('todo', 1)
    expect(sent()).toEqual([[C, { column_id: 'todo', position: 1250, version: 1 }]])
  })

  it('drops the card before the one below when the one above has left', async () => {
    await visit()
    const held = await take(C)
    write(A, { column_id: 'doing' })
    await refresh()
    await held.drop('todo', 1)
    expect(sent()).toEqual([[C, { column_id: 'todo', position: 1000, version: 1 }]])
  })

  it('sends the newer version when only the content changed', async () => {
    await visit()
    const held = await take(C)
    write(C, { title: 'Renamed' })
    await refresh()
    await held.drop('doing', 0)
    expect(sent()).toEqual([[C, { column_id: 'doing', position: 1000, version: 2 }]])
  })

  it.each([
    ['column', { column_id: 'review' }],
    ['position', { position: 100 }],
  ])(
    'sends the version the user saw when another changed the %s, to be refused',
    async (_, change) => {
      await visit()
      const held = await take(C)
      write(C, change)
      await refresh()
      vi.mocked(updateCard).mockRejectedValueOnce(conflict)
      await held.drop('doing', 0)
      expect(sent()).toEqual([[C, { column_id: 'doing', position: 1000, version: 1 }]])
      expect(failures()[0]).toContain('changed somewhere else')
    },
  )

  it('writes nothing when it is dropped back where it was, whatever happened meanwhile', async () => {
    await visit()
    const held = await take(C)
    write(C, { column_id: 'doing' })
    await refresh()
    await held.drop('todo', 2)
    expect(sent()).toEqual([])
    expect(shown('doing')).toEqual(['Charlie'])
  })

  it('writes nothing when someone else has already put it there', async () => {
    await visit()
    const held = await take(C)
    write(C, { position: 100 })
    await refresh()
    await held.drop('todo', 0)
    expect(sent()).toEqual([])
    expect(failures()).toEqual([])
  })

  it('says so when the card has gone', async () => {
    await visit()
    const held = await take(C)
    db.tables.cards = db.tables.cards!.filter((card) => card.id !== C)
    await refresh()
    await held.drop('doing', 0)
    expect(sent()).toEqual([])
    expect(failures()).toEqual(['“Charlie” is no longer on this board, so it was not moved.'])
  })

  it('writes nothing and says why when changes were paused meanwhile', async () => {
    await visit()
    const held = await take(C)
    useServerStatusStore().status = 'offline'
    await flushPromises()
    await held.drop('doing', 0)
    expect(sent()).toEqual([])
    expect(failures()[0]).toContain('Could not move “Charlie”. Changes paused:')
  })

  it('writes nothing and says so when the role no longer allows it', async () => {
    await visit()
    const held = await take(C)
    db.tables.project_members = [makeMember('u1', 'Ann', 'viewer')]
    await refresh()
    await held.drop('doing', 0)
    expect(sent()).toEqual([])
    expect(failures()).toEqual([
      'Could not move “Charlie”. You are not allowed to move it there now.',
    ])
  })

  it('says so when the column it was dropped in has been removed', async () => {
    await visit()
    const held = await take(C)
    const to = list('doing')
    db.tables.board_columns = db.tables.board_columns!.filter((column) => column.id !== 'doing')
    to.append(held.item)
    const source = options('todo')
    await refresh()
    source.onEnd!({
      item: held.item,
      from: held.from,
      to,
      newDraggableIndex: 0,
      originalEvent: new Event('pointerup'),
    } as never)
    await flushPromises()
    expect(sent()).toEqual([])
    expect(failures()).toEqual([
      'Could not move “Charlie”. That column is no longer part of this project.',
    ])
  })

  it('writes nothing for a press that never became a drag, whatever is reported', async () => {
    await visit()
    const held = await take(C, 'mouse', true)
    await held.drop('doing', 0)
    expect(sent()).toEqual([])
    await held.letGo()
    expect(shown('todo')).toEqual(['Alpha', 'Bravo', 'Charlie'])
  })

  const press = (cardId: string, pointerType = 'mouse'): void => {
    const init = { bubbles: true, pointerType, isPrimary: true }
    cardEl(cardId).dispatchEvent(new PointerEvent('pointerdown', init))
  }

  it('catches up at the next press if a release was never heard', async () => {
    await visit()
    press(A)
    write(B, { title: 'Renamed' })
    await refresh()
    expect(shown('todo')).toContain('Bravo')
    press(A)
    await flushPromises()
    expect(shown('todo')).toContain('Renamed')
  })

  it('catches up when the browser’s menu takes the release', async () => {
    await visit()
    press(A)
    write(B, { title: 'Renamed' })
    await refresh()
    cardEl(A).dispatchEvent(new Event('contextmenu', { bubbles: true, cancelable: true }))
    await flushPromises()
    expect(shown('todo')).toContain('Renamed')
  })

  it('catches up when the pressed column is removed', async () => {
    await visit()
    press(D, 'touch')
    write(B, { title: 'Renamed' })
    db.tables.board_columns = db.tables.board_columns!.filter((column) => column.id !== 'review')
    await refresh()
    await flushPromises()
    expect(shown('todo')).toContain('Renamed')
  })

  it('does not write when the system takes the gesture away', async () => {
    await visit()
    const held = await take(C, 'touch')
    await held.drop('todo', 0, 'touchcancel')
    expect(sent()).toEqual([])
    expect(shown('todo')).toEqual(['Alpha', 'Bravo', 'Charlie'])
  })
})

describe('what may be dragged, and where', () => {
  const all = ['todo', 'review', 'doing', 'done']
  const targets = () => all.filter(accepts)

  it('lets an owner drag any card anywhere', async () => {
    await visit()
    expect([A, D].map(isLocked)).toEqual([false, false])
    await take(D)
    expect(targets()).toEqual(all)
  })

  it('keeps an editor’s card inside Pending approval, and says why', async () => {
    await visit('editor')
    expect(isLocked(D)).toBe(false)
    await take(D)
    expect(targets()).toEqual(['review'])
    expect(options('review').sort).toBe(true)
    expect(view.text()).toContain(
      'Only an approver or owner can move a card out of Pending approval.',
    )
    const todo = view.findAll('section')[0]!
    expect(todo.text()).toContain('Not allowed')
    expect(view.findAll('section')[1]!.text()).not.toContain('Not allowed')
  })

  it('lets an editor drag other cards into Pending approval', async () => {
    await visit('editor')
    await take(A)
    expect(targets()).toEqual(all)
    expect(view.text()).not.toContain('Only an approver')
  })

  it('lets an approver only move cards out of Pending approval, without reordering', async () => {
    await visit('approver')
    expect([A, D].map(isLocked)).toEqual([true, false])
    await take(D)
    expect(targets()).toEqual(['todo', 'doing', 'done'])
    expect(options('review').sort).toBe(false)
  })

  it('lets a viewer drag nothing', async () => {
    await visit('viewer')
    expect([A, D].map(isLocked)).toEqual([true, true])
    expect(options('todo').filter).toBe('[data-locked]')
  })

  it('locks every card while changes are paused', async () => {
    await visit()
    useServerStatusStore().status = 'offline'
    await flushPromises()
    expect([A, D].map(isLocked)).toEqual([true, true])
    expect(options('todo').sort).toBe(false)
  })

  it('locks every card of an archived project', async () => {
    db.tables.projects = [{ ...makeProject({ archived_at: '2026-01-01T00:00:00Z' }) }]
    await visit()
    expect([A, D].map(isLocked)).toEqual([true, true])
  })

  it('locks a card that is still being created', async () => {
    await visit()
    vi.mocked(createCard).mockReturnValue(new Promise(() => undefined))
    const pending = id(9)
    useBoardStore()
      .createCard(PROJECT_ID, 'todo', 'Soon', pending)
      .catch(() => undefined)
    await flushPromises()
    expect(isLocked(pending)).toBe(true)
    expect(isLocked(A)).toBe(false)
  })

  describe('on a phone', () => {
    beforeEach(() => (isWide = false))

    it('says that the card was moved away while it was held', async () => {
      await visit()
      const held = await take(C, 'touch')
      write(C, { column_id: 'done' })
      await refresh()
      await held.drop('todo', 0)
      expect(sent()).toEqual([])
      expect(failures()).toEqual([
        'Could not move “Charlie”. It was moved to another column while you held it.',
      ])
      expect(shown('done')).toEqual(['Charlie'])
    })

    it('keeps a card in its column', async () => {
      await visit()
      await take(A, 'touch')
      expect(targets()).toEqual(['todo'])
      expect(view.text()).not.toContain('Not allowed')
    })

    it('has nothing for an approver to drag', async () => {
      await visit('approver')
      expect(isLocked(D)).toBe(true)
    })

    it('keeps the columns still while a card is lifted', async () => {
      await visit()
      const scroller = view.get('section').element.parentElement!
      expect(scroller.classList).toContain('snap-x')
      const held = await take(A, 'touch', true)
      expect(scroller.classList).toContain('overflow-x-hidden')
      expect(scroller.classList).not.toContain('snap-x')
      expect(cardEl(A).classList).toContain('outline-2')
      await held.letGo()
      expect(scroller.classList).toContain('snap-x')
    })
  })
})

describe('gestures', () => {
  const click = async (cardId: string, detail = 1): Promise<void> => {
    cardEl(cardId)
      .querySelector('button')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
    await flushPromises()
  }
  const isOpen = (): boolean => view.get('dialog').element.hasAttribute('open')
  const moveFinger = (): boolean => {
    const event = new Event('touchmove', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('does not open the card that was dragged', async () => {
    await visit()
    await (await take(B)).drop('todo', 1)
    await click(B)
    expect(isOpen()).toBe(false)
    // The next press is a fresh one.
    cardEl(B).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await click(B)
    expect(isOpen()).toBe(true)
  })

  it('opens at the next press when the drag ended without a click', async () => {
    await visit()
    await (await take(B)).drop('todo', 1)
    cardEl(B).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    await click(B)
    expect(isOpen()).toBe(true)
  })

  it('does not open a card lifted by a long press and let go', async () => {
    await visit()
    await (await take(B, 'touch', true)).letGo()
    await click(B)
    expect(isOpen()).toBe(false)
  })

  it('opens a tapped card on iOS, where a mousedown follows the tap', async () => {
    await visit()
    const li = cardEl(B)
    li.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
    const emulated = { item: li, from: li.parentElement, originalEvent: new Event('mousedown') }
    options('todo').onChoose!(emulated as never)
    await click(B)
    expect(isOpen()).toBe(true)
  })

  it('opens a card that a mouse only clicked', async () => {
    await visit()
    await (await take(B, 'mouse', true)).letGo()
    await click(B)
    expect(isOpen()).toBe(true)
  })

  it('opens from the keyboard after a drag', async () => {
    await visit()
    await (await take(B)).drop('todo', 1)
    await click(B, 0)
    expect(isOpen()).toBe(true)
  })

  it('stops the page scrolling only while a card is lifted', async () => {
    await visit()
    expect(moveFinger()).toBe(false)
    const held = await take(B, 'touch', true)
    expect(moveFinger()).toBe(true)
    await held.letGo()
    expect(moveFinger()).toBe(false)
    const dragged = await take(B)
    expect(moveFinger()).toBe(true)
    await dragged.drop('todo', 1)
    expect(moveFinger()).toBe(false)
  })

  it('shows no browser menu on a long press, and keeps the right click', async () => {
    await visit()
    const menu = (pointerType: string): boolean => {
      const li = cardEl(A)
      li.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType }))
      const event = new Event('contextmenu', { bubbles: true, cancelable: true })
      li.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(menu('touch')).toBe(true)
    expect(menu('mouse')).toBe(false)
    expect(cardEl(A).classList).toContain('select-none')
  })

  it('waits for a long press on touch and a small distance with a mouse', async () => {
    await visit()
    expect(options('todo')).toMatchObject({
      delay: 275,
      delayOnTouchOnly: true,
      fallbackTolerance: 5,
      forceFallback: true,
      animation: 0,
      scroll: true,
      fallbackOnBody: true,
    })
  })

  it('leaves no dragged copy behind when the board is left mid-drag', async () => {
    await visit()
    await take(B)
    const ghost = document.createElement('li')
    ghost.className = options('todo').fallbackClass!
    document.body.append(ghost)
    view.unmount()
    expect(document.body.contains(ghost)).toBe(false)
  })
})

describe('Move up and Move down', () => {
  async function openCard(cardId: string): Promise<void> {
    cardEl(cardId).querySelector('button')!.click()
    await flushPromises()
  }
  const button = (name: string) =>
    view.findAll<HTMLButtonElement>('dialog button').find((found) => found.text().includes(name))
  async function press(name: string): Promise<void> {
    await button(name)!.trigger('click')
    await flushPromises()
  }
  const isOff = (name: string): boolean => button(name)!.attributes('disabled') !== undefined

  it('moves the card one place, announces it and keeps the focus', async () => {
    await visit()
    await openCard(C)
    expect(isOff('Move down')).toBe(true)
    button('Move up')!.element.focus()
    await press('Move up')
    expect(sent()).toEqual([[C, { column_id: 'todo', position: 1500, version: 1 }]])
    expect(shown('todo')).toEqual(['Alpha', 'Charlie', 'Bravo'])
    expect(view.get('dialog').text()).toContain('“Charlie” moved to position 2 of 3 in To do.')
    expect(document.activeElement).toBe(button('Move up')!.element)
    await press('Move up')
    expect(shown('todo')).toEqual(['Charlie', 'Alpha', 'Bravo'])
    // At the top that button is off: the focus goes to the other.
    expect(document.activeElement).toBe(button('Move down')!.element)
    await press('Move down')
    expect(shown('todo')).toEqual(['Alpha', 'Charlie', 'Bravo'])
  })

  it('says in the sheet that a move failed, and puts the card back', async () => {
    await visit()
    await openCard(C)
    vi.mocked(updateCard).mockRejectedValueOnce(new ApiError(503, 'down', null))
    await press('Move up')
    expect(shown('todo')).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(view.get('dialog [role="alert"]').text()).toContain('Could not move “Charlie”.')
    expect(failures()).toEqual([])
  })

  it('reports a failure that arrives after the sheet has closed', async () => {
    await visit()
    await openCard(C)
    const answer = holdAnswer()
    await press('Move up')
    await view.get('button[aria-label="Close"]').trigger('click')
    await flushPromises()
    answer.fail(new ApiError(503, 'down', null))
    await flushPromises()
    expect(failures()).toHaveLength(1)
  })

  it('is off while changes are paused', async () => {
    await visit()
    await openCard(B)
    useServerStatusStore().status = 'offline'
    await flushPromises()
    expect([isOff('Move up'), isOff('Move down')]).toEqual([true, true])
  })

  it('is offered to an editor inside Pending approval, not to an approver', async () => {
    db.tables.cards = [...db.tables.cards!, row(id(5), 'review', 2000)]
    await visit('editor')
    await openCard(D)
    expect(button('Move down')).toBeDefined()
    view.unmount()
    setActivePinia(createPinia())
    Object.assign(useAuthStore(), { session: { user: { id: 'u1' } } })
    await visit('approver')
    await openCard(D)
    expect(button('Move down')).toBeUndefined()
  })

  it('is not offered to the only card of a column', async () => {
    await visit()
    await openCard(D)
    expect(button('Move up')).toBeUndefined()
  })
})
