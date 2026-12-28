// Tests for touching board cards while the board changes, with the real SortableJS underneath: it
// remembers the element pressed at `touchstart`, which is what a fake of its events can't show.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
vi.mock('@/lib/supabase', () => ({ supabase: db }))
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  getMe: vi.fn(),
  updateCard: vi.fn(),
}))

import { getMe, updateCard } from '@/api/client'
import BoardView from '@/views/BoardView.vue'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import {
  makeColumn,
  makeFullCard,
  makeMember,
  makeProject,
  PROJECT_ID,
} from '@/stores/board.fixtures'

/** Longer than the long press. */
const LONG_PRESS_MS = 320

let view: VueWrapper

enableAutoUnmount(afterEach)

function row(id: string, position: number, column = 'todo') {
  return { ...makeFullCard({ id, column_id: column, position, title: id }) }
}

beforeEach(async () => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  db.reset()
  db.tables.projects = [{ ...makeProject() }]
  db.tables.project_members = [makeMember('u1', 'Ann', 'owner')]
  db.tables.board_columns = [
    makeColumn(),
    makeColumn({ id: 'doing', name: 'Doing', category: 'in_progress', position: 2 }),
  ]
  db.tables.cards = [row('one', 1000), row('two', 2000), row('three', 3000)]
  vi.mocked(getMe).mockResolvedValue({
    id: 'u1',
    email: null,
    display_name: 'Ann',
    avatar_url: null,
    timezone: 'UTC',
  })
  Object.assign(useAuthStore(), { session: { user: { id: 'u1' } } })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/projects/:projectId', component: BoardView, props: true }],
  })
  await router.push(`/projects/${PROJECT_ID}`)
  view = mount(defineComponent({ render: () => [h(RouterView)] }), {
    global: { plugins: [router] },
    attachTo: document.body,
  })
  await flushPromises()
})

const card = (id: string): HTMLElement => view.get<HTMLElement>(`li[data-card-id="${id}"]`).element
const shown = (column = 'todo'): (string | undefined)[] =>
  view
    .findAll<HTMLElement>(`ul[data-column-id="${column}"] > li`)
    .map((li) => li.element.dataset.cardId)
const isLifted = (id: string): boolean => card(id).classList.contains('outline-2')
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A finger on a card: the events a browser sends, at the element that was touched. */
function touch(id: string) {
  const target = card(id).querySelector('button')!
  const at = { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }
  const pointer = { ...at, pointerType: 'touch', isPrimary: true, button: 0 }
  target.dispatchEvent(new PointerEvent('pointerdown', pointer))
  target.dispatchEvent(new TouchEvent('touchstart', at))
  return {
    async lift(): Promise<void> {
      target.dispatchEvent(new TouchEvent('touchend', at))
      await wait(10)
      await flushPromises()
    },
  }
}

async function refresh(cards: ReturnType<typeof row>[]): Promise<void> {
  db.tables.cards = cards
  await useBoardStore().load(PROJECT_ID)
  await flushPromises()
}

const CHANGES = [
  ['goes to another column', () => [row('one', 1000), row('two', 2000, 'doing')]],
  ['leaves the board', () => [row('one', 1000)]],
  ['moves up', () => [row('two', 500), row('one', 1000), row('three', 3000)]],
  ['gets a new card above', () => [row('new', 1), row('one', 1000), row('two', 2000)]],
] as const

describe.each(CHANGES)('a refresh in which the touched card %s', (_, changed) => {
  const after = () => ({
    todo: changed()
      .filter((c) => c.column_id === 'todo')
      .map((c) => c.id),
    doing: changed()
      .filter((c) => c.column_id === 'doing')
      .map((c) => c.id),
  })

  it.each([
    ['a tap or scroll', 0],
    ['a long press', LONG_PRESS_MS],
  ])('waits for the finger to leave: %s', async (__, held) => {
    const finger = touch('two')
    await refresh(changed())
    await wait(held)
    expect(shown()).toEqual(['one', 'two', 'three'])
    await finger.lift()
    expect(shown()).toEqual(after().todo)
    expect(shown('doing')).toEqual(after().doing)
    expect(updateCard).not.toHaveBeenCalled()

    // SortableJS has let go too: the next long press lifts a card.
    const next = touch('one')
    await wait(LONG_PRESS_MS)
    await flushPromises()
    expect(isLifted('one')).toBe(true)
    await next.lift()
  })
})
