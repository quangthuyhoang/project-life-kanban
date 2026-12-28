// Tests for the project controls on the board: who sees them, what they ask before acting, and
// where failures are said. Real router, stores and sheets.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
vi.mock('@/lib/supabase', () => ({ supabase: db }))
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  getMe: vi.fn(),
  createColumn: vi.fn(),
  updateColumn: vi.fn(),
  updateProject: vi.fn(),
  createCard: vi.fn(),
}))

import {
  ApiError,
  createCard,
  createColumn,
  getMe,
  updateColumn,
  updateProject,
} from '@/api/client'
import BoardView from '@/views/BoardView.vue'
import FailureCentre from '@/views/FailureCentre.vue'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import { useFailuresStore } from '@/stores/failures'
import { SLOW_SAVE_MS } from '@/stores/writeQueue'
import { useServerStatusStore } from '@/stores/serverStatus'
import {
  makeColumn,
  makeFullCard,
  makeMember,
  makeProject,
  OTHER_PROJECT_ID,
  PROJECT_ID,
} from '@/stores/board.fixtures'
import { makeColumnOut, makeProjectOut } from '@/stores/projectAdmin.fixtures'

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

async function visit(path = `/projects/${PROJECT_ID}`): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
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

const all = (selector: string) => view.findAll(selector)
const buttonNamed = (name: string) =>
  all('button').find((b) => (b.attributes('aria-label') ?? b.text()) === name)
function button(name: string) {
  const found = buttonNamed(name)
  if (!found) throw new Error(`no button "${name}" in: ${view.text()}`)
  return found
}
const byLabel = <T extends Element = HTMLInputElement>(label: string) =>
  view.get<T>(`[aria-label="${label}"]`)
// What is said in place, and what the app keeps for what has gone out of sight.
const alerts = (): string[] =>
  all('[role="alert"], section[aria-label="Not saved"] li > p').map((a) => a.text())
const kept = (): string[] => useFailuresStore().list.map((failure) => failure.message)
const columnNames = (): string[] => all('section h2 > span:first-child').map((s) => s.text())
const sheetOrder = (): string[] =>
  all('ol input').map((input) => (input.element as HTMLInputElement).value)

async function tap(name: string): Promise<void> {
  await button(name).trigger('click')
  await flushPromises()
}

async function choose(label: string, value: string): Promise<void> {
  await byLabel<HTMLSelectElement>(label).setValue(value)
  await flushPromises()
}

function asMember(role: string): void {
  db.tables.project_members = [makeMember('u1', 'Ann', role)]
}

function archived(): void {
  db.tables.projects = [{ ...makeProject({ archived_at: '2026-12-01T00:00:00Z' }) }]
}

const offline = new ApiError(0, 'Network error')
const refusal = (code: string) => new ApiError(409, 'refused', { code })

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
    makeColumn({ position: 1000 }),
    makeColumn({ id: 'doing', name: 'Doing', category: 'in_progress', position: 2000 }),
    makeColumn({ id: 'done', name: 'Done', category: 'done', position: 3000 }),
  ]
  db.tables.cards = [{ ...makeFullCard() }]
  Object.assign(useAuthStore(), { session: { user: { id: 'u1' } } })
})

describe('who sees the project controls', () => {
  it.each(['editor', 'approver', 'viewer'])('shows none to a %s', async (role) => {
    asMember(role)
    await visit()
    expect(buttonNamed('Columns')).toBeUndefined()
    expect(buttonNamed('Project settings')).toBeUndefined()
  })

  it('shows both to the owner, off while the server is down with the reason', async () => {
    await visit()
    expect(button('Columns').attributes('disabled')).toBeUndefined()
    useServerStatusStore().report('offline')
    await flushPromises()
    for (const name of ['Columns', 'Project settings']) {
      const control = button(name)
      expect(control.attributes('disabled')).toBeDefined()
      const reason = view.get(`[id="${control.attributes('aria-describedby')}"]`)
      expect(reason.text()).toContain('unreachable')
    }
  })

  it('turns an open sheet read-only when the server goes down', async () => {
    await visit()
    await tap('Columns')
    useServerStatusStore().report('offline')
    await flushPromises()
    expect(byLabel('Name of column Doing').attributes('readonly')).toBeDefined()
    expect(byLabel('Category of Doing').attributes('disabled')).toBeDefined()
    expect(button('Move Doing up').attributes('disabled')).toBeDefined()
    await view.get('dialog input[id$="new-name"]').setValue('Later')
    expect(button('Add column').attributes('disabled')).toBeDefined()
    expect(view.get('dialog').text()).toContain('Changes paused')
  })
})

describe('an archived project', () => {
  beforeEach(archived)

  it('says so and turns adding off with that reason', async () => {
    await visit()
    expect(view.text()).toContain('This project is archived and read-only.')
    const add = button('+ Add card to To do')
    expect(add.attributes('disabled')).toBeDefined()
    expect(view.get(`[id="${add.attributes('aria-describedby')}"]`).text()).toContain('archived')
    expect(buttonNamed('Columns')).toBeUndefined()
    expect(buttonNamed('Project settings')).toBeUndefined()
  })

  it('opens a card read-only', async () => {
    await visit()
    await view.get('li button').trigger('click')
    await flushPromises()
    expect(view.get('dialog').text()).toContain('Changes paused: this project is archived.')
    for (const name of ['Move to…', 'Complete', 'Save']) {
      expect(button(name).attributes('disabled')).toBeDefined()
    }
  })

  it('lets the owner restore it', async () => {
    vi.mocked(updateProject).mockResolvedValue(makeProjectOut())
    await visit()
    await tap('Restore project')
    expect(updateProject).toHaveBeenCalledWith(PROJECT_ID, { archived: false })
    expect(view.text()).not.toContain('read-only')
    expect(button('+ Add card to To do').attributes('disabled')).toBeUndefined()
  })

  it('offers no Restore to others', async () => {
    asMember('editor')
    await visit()
    expect(view.text()).toContain('archived and read-only')
    expect(buttonNamed('Restore project')).toBeUndefined()
  })

  it('says why a restore failed, next to the button', async () => {
    vi.mocked(updateProject).mockRejectedValue(offline)
    await visit()
    await tap('Restore project')
    expect(alerts().join()).toContain('Could not reach the server')
  })

  it('turns Restore off while the server is down', async () => {
    await visit()
    useServerStatusStore().report('offline')
    await flushPromises()
    expect(button('Restore project').attributes('disabled')).toBeDefined()
  })
})

it('learns that a project was archived elsewhere when a card write is refused', async () => {
  vi.mocked(createCard).mockImplementation(() => {
    archived()
    return Promise.reject(refusal('project_archived'))
  })
  await visit()
  await tap('+ Add card to To do')
  await view.get('input[enterkeyhint="done"]').setValue('Milk')
  await view.get('dialog form').trigger('submit')
  await flushPromises()
  expect(view.text()).toContain('This project is archived. Nothing was saved.')
  expect(view.text()).toContain('archived and read-only')
})

describe('project settings', () => {
  const save = async (): Promise<void> => {
    await view.get('dialog form').trigger('submit')
    await flushPromises()
  }
  const nameInput = () => view.get<HTMLInputElement>('dialog input[type="text"]')

  it('saves only what changed, once, and shows it in the header at once', async () => {
    let answer: (project: ReturnType<typeof makeProjectOut>) => void = () => undefined
    vi.mocked(updateProject).mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await visit()
    await tap('Project settings')
    await nameInput().setValue('Home')
    await view.get('input[value="#dc2626"]').setValue()
    await save()
    expect(updateProject).toHaveBeenCalledWith(PROJECT_ID, { name: 'Home', color: '#dc2626' })
    expect(view.get('h1').text()).toBe('Home')
    expect(button('Saving…').attributes('disabled')).toBeDefined()
    await save()
    // A second one would be waiting its turn, so look after the first is answered.
    answer(makeProjectOut({ name: 'Home', color: '#dc2626' }))
    await flushPromises()
    expect(updateProject).toHaveBeenCalledTimes(1)
  })

  it('rolls the header back on failure, keeping what was typed and saying why', async () => {
    vi.mocked(updateProject).mockRejectedValue(offline)
    await visit()
    await tap('Project settings')
    await nameInput().setValue('Home')
    await save()
    expect(view.get('h1').text()).toBe('House')
    expect(nameInput().element.value).toBe('Home')
    expect(view.get('dialog [role="alert"]').text()).toContain('Could not reach the server')
    expect(button('Save').attributes('disabled')).toBeUndefined()
  })

  it('has nothing left to save after a save', async () => {
    vi.mocked(updateProject).mockResolvedValue(makeProjectOut({ name: 'Home' }))
    await visit()
    await tap('Project settings')
    await nameInput().setValue('Home ')
    await save()
    expect(button('Save').attributes('disabled')).toBeDefined()
  })

  it.each([
    ['closed', true],
    ['still open', false],
  ])('keeps a failed save for the next screen, the sheet %s on leaving', async (_, isClosed) => {
    let fail: (reason: unknown) => void = () => undefined
    vi.mocked(updateProject).mockReturnValue(new Promise((_, reject) => (fail = reject)))
    await visit()
    await tap('Project settings')
    await nameInput().setValue('Home')
    await save()
    if (isClosed) await tap('Close')
    await router.push('/projects')
    fail(offline)
    await flushPromises()
    expect(kept()).toEqual([
      'Renaming “House” to “Home”: Could not reach the server, so this may not have been saved.',
    ])
  })

  it('says a slow save is still running', async () => {
    vi.mocked(updateProject).mockReturnValue(new Promise(() => undefined))
    await visit()
    await tap('Project settings')
    await nameInput().setValue('Home')
    vi.useFakeTimers()
    await view.get('dialog form').trigger('submit')
    expect(view.text()).not.toContain('Saving changes…')
    await vi.advanceTimersByTimeAsync(SLOW_SAVE_MS)
    expect(view.text()).toContain('Saving changes…')
    vi.useRealTimers()
  })

  it('says above the board when a save fails after the sheet was closed', async () => {
    let fail: (reason: unknown) => void = () => undefined
    vi.mocked(updateProject).mockReturnValue(new Promise((_, reject) => (fail = reject)))
    await visit()
    await tap('Project settings')
    await nameInput().setValue('Home')
    await save()
    await tap('Close')
    fail(offline)
    await flushPromises()
    expect(alerts().join()).toContain('Could not reach the server')
  })

  it('keeps a color from outside the palette until another is picked', async () => {
    db.tables.projects = [{ ...makeProject({ color: '#123456' }) }]
    await visit()
    await tap('Project settings')
    expect(view.get<HTMLInputElement>('input[value="#123456"]').element.checked).toBe(true)
    await view.get('input[value="#dc2626"]').setValue()
    expect(view.find('input[value="#123456"]').exists()).toBe(true)
    await view.get('input[value="#dc2626"]').setValue()
  })

  it('asks before archiving, then returns to Projects', async () => {
    vi.mocked(updateProject).mockResolvedValue(
      makeProjectOut({ archived_at: '2026-12-27T00:00:00Z' }),
    )
    await visit()
    await tap('Project settings')
    await tap('Archive project…')
    expect(updateProject).not.toHaveBeenCalled()
    await tap('Keep project')
    expect(buttonNamed('Archive')).toBeUndefined()
    await tap('Archive project…')
    await tap('Archive')
    expect(updateProject).toHaveBeenCalledWith(PROJECT_ID, { archived: true })
    expect(router.currentRoute.value.path).toBe('/projects')
  })

  it('says why archiving failed and stays on the board', async () => {
    vi.mocked(updateProject).mockRejectedValue(offline)
    await visit()
    await tap('Project settings')
    await tap('Archive project…')
    await tap('Archive')
    expect(view.get('dialog [role="alert"]').text()).toContain('Could not reach the server')
    expect(router.currentRoute.value.path).toBe(`/projects/${PROJECT_ID}`)
  })

  it('offers no archive for the Life Inbox', async () => {
    db.tables.projects = [{ ...makeProject({ is_private_inbox: true }) }]
    await visit()
    await tap('Project settings')
    expect(buttonNamed('Archive project…')).toBeUndefined()
  })
})

describe('columns', () => {
  async function openColumns(): Promise<void> {
    await visit()
    await tap('Columns')
  }
  const rename = async (name: string): Promise<void> => {
    await byLabel('Name of column Doing').setValue(name)
    await view.get('ol li:nth-child(2) form').trigger('submit')
    await flushPromises()
  }

  it('shows a rename on the board at once, and rolls it back with the reason', async () => {
    let fail: (reason: unknown) => void = () => undefined
    vi.mocked(updateColumn).mockReturnValue(new Promise((_, reject) => (fail = reject)))
    await openColumns()
    await rename('Now')
    expect(updateColumn).toHaveBeenCalledWith('doing', { name: 'Now' })
    expect(columnNames()).toEqual(['To do', 'Now', 'Done'])
    fail(offline)
    await flushPromises()
    expect(columnNames()).toEqual(['To do', 'Doing', 'Done'])
    expect(sheetOrder()).toContain('Now')
    expect(view.get('ol li:nth-child(2) [role="alert"]').text()).toContain('Could not reach')
  })

  it('says so in the sheet while a save is slow', async () => {
    vi.mocked(updateColumn).mockReturnValue(new Promise(() => undefined))
    await openColumns()
    vi.useFakeTimers()
    await button('Move Doing up').trigger('click')
    await vi.advanceTimersByTimeAsync(SLOW_SAVE_MS)
    expect(view.get('dialog').text()).toContain('Saving changes…')
    vi.useRealTimers()
  })

  it.each([
    ['a rename', () => rename('Now'), 'Renaming “Doing” to “Now”'],
    ['a move', () => tap('Move Doing up'), 'Moving “Doing”'],
    ['a category change', () => choose('Category of Doing', 'blocked'), 'Changing the category'],
  ])('still tells of %s that fails after the sheet was closed', async (_, act, what) => {
    let fail: (reason: unknown) => void = () => undefined
    vi.mocked(updateColumn).mockReturnValue(new Promise((_, reject) => (fail = reject)))
    await openColumns()
    await act()
    await tap('Close')
    fail(offline)
    await flushPromises()
    expect(alerts().join()).toContain(what)
    await tap('Dismiss')
    expect(alerts()).toEqual([])
  })

  it('moves a column up, keeps focus on the button and announces the position', async () => {
    vi.mocked(updateColumn).mockReturnValue(new Promise(() => undefined))
    await openColumns()
    const up = button('Move Doing up').element
    if (up instanceof HTMLElement) up.focus()
    await tap('Move Doing up')
    expect(updateColumn).toHaveBeenCalledWith('doing', { position: 0 })
    expect(columnNames()).toEqual(['Doing', 'To do', 'Done'])
    expect(sheetOrder()).toEqual(['Doing', 'To do', 'Done'])
    expect(document.activeElement).toBe(button('Move Doing up').element)
    expect(view.get('dialog [role="status"]').text()).toBe('Doing moved to position 1 of 3.')
    // At the top the button stays focusable and does nothing.
    expect(button('Move Doing up').attributes('aria-disabled')).toBe('true')
    await tap('Move Doing up')
    expect(columnNames()).toEqual(['Doing', 'To do', 'Done'])
  })

  it('puts a column back when moving it fails', async () => {
    vi.mocked(updateColumn).mockRejectedValue(offline)
    await openColumns()
    await tap('Move Doing down')
    expect(columnNames()).toEqual(['To do', 'Doing', 'Done'])
    expect(view.get('ol li:nth-child(2) [role="alert"]').text()).toContain('Could not reach')
  })

  it('asks, with the number of cards, before a category changes to Done', async () => {
    vi.mocked(updateColumn).mockResolvedValue(makeColumnOut({ category: 'done', position: 1000 }))
    await openColumns()
    await choose('Category of To do', 'done')
    expect(view.text()).toContain('Its 1 card will be marked completed.')
    expect(updateColumn).not.toHaveBeenCalled()
    await tap('Cancel')
    expect(byLabel<HTMLSelectElement>('Category of To do').element.value).toBe('todo')
    await choose('Category of To do', 'done')
    await tap('Change')
    expect(updateColumn).toHaveBeenCalledWith('todo', { category: 'done' })
  })

  it('asks before a category changes from Done, and shows the refusal there', async () => {
    vi.mocked(updateColumn).mockRejectedValue(refusal('needs_done_column'))
    await openColumns()
    await choose('Category of Done', 'todo')
    expect(view.text()).toContain('Its 0 cards will be reopened.')
    expect(updateColumn).not.toHaveBeenCalled()
    await tap('Change')
    expect(view.get('ol li:nth-child(3) [role="alert"]').text()).toBe(
      'A project needs a Done column.',
    )
    expect(byLabel<HTMLSelectElement>('Category of Done').element.value).toBe('done')
  })

  it('changes between other categories without asking, one write at a time', async () => {
    vi.mocked(updateColumn).mockReturnValue(new Promise(() => undefined))
    await openColumns()
    await choose('Category of Doing', 'blocked')
    expect(view.find('[role="alertdialog"]').exists()).toBe(false)
    await choose('Category of Doing', 'backlog')
    expect(updateColumn).toHaveBeenCalledTimes(1)
    expect(byLabel<HTMLSelectElement>('Category of Doing').element.value).toBe('blocked')
  })

  it('adds a column once, shows it on the board and clears the field', async () => {
    let answer: (column: ReturnType<typeof makeColumnOut>) => void = () => undefined
    vi.mocked(createColumn).mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await openColumns()
    const input = view.get<HTMLInputElement>('dialog input[id$="new-name"]')
    await input.setValue(' Later ')
    const form = view.get('dialog ol + form')
    await form.trigger('submit')
    await form.trigger('submit')
    expect(createColumn).toHaveBeenCalledWith(PROJECT_ID, {
      name: 'Later',
      category: 'todo',
      id: expect.any(String),
    })
    db.tables.board_columns = [
      ...(db.tables.board_columns ?? []),
      makeColumn({ id: 'new', name: 'Later', position: 4000 }),
    ]
    answer(makeColumnOut({ id: 'new', name: 'Later', position: 4000 }))
    await flushPromises()
    // A second add would have been waiting its turn.
    expect(createColumn).toHaveBeenCalledTimes(1)
    expect(columnNames()).toEqual(['To do', 'Doing', 'Done', 'Later'])
    expect(input.element.value).toBe('')
  })
})

describe('losing the controls mid-edit', () => {
  const settings = () => view.find('dialog input[type="text"]')

  it('says why the sheet closed, and keeps what had failed in it', async () => {
    let fail: (reason: unknown) => void = () => undefined
    vi.mocked(updateColumn).mockReturnValue(new Promise((_, reject) => (fail = reject)))
    await visit()
    await tap('Columns')
    await byLabel('Name of column Doing').setValue('Now')
    await view.get('dialog li:nth-child(2) form').trigger('submit')
    await flushPromises()
    asMember('editor')
    fail(refusal('forbidden'))
    await flushPromises()
    expect(view.find('dialog ol').exists()).toBe(false)
    expect(kept()).toEqual([
      expect.stringContaining('were closed because you are no longer an owner'),
      'Renaming “Doing” to “Now”: Only an owner can do that.',
    ])
  })

  it('keeps what had already failed in a sheet that then closes', async () => {
    vi.mocked(updateColumn).mockRejectedValue(offline)
    await visit()
    await tap('Columns')
    await byLabel('Name of column Doing').setValue('Now')
    await view.get('dialog li:nth-child(2) form').trigger('submit')
    await flushPromises()
    expect(kept()).toEqual([])
    asMember('editor')
    await useBoardStore().load(PROJECT_ID)
    await flushPromises()
    expect(kept()).toContainEqual(expect.stringContaining('Renaming “Doing” to “Now”'))
  })

  it('says nothing about a sheet closed by going to another board', async () => {
    await visit()
    await tap('Project settings')
    await router.push('/projects/99999999-9999-4999-8999-999999999999')
    await flushPromises()
    expect(kept()).toEqual([])
  })

  it('says so when someone else archives the project under an open sheet', async () => {
    await visit()
    await tap('Project settings')
    archived()
    await useBoardStore().load(PROJECT_ID)
    await flushPromises()
    expect(settings().exists()).toBe(false)
    expect(kept()).toEqual([expect.stringContaining('the project was archived')])
  })

  it('says nothing about a sheet closed by archiving from it', async () => {
    vi.mocked(updateProject).mockImplementation(() => {
      archived()
      return Promise.resolve(makeProjectOut({ archived_at: '2026-12-27T00:00:00Z' }))
    })
    await visit()
    await tap('Project settings')
    await tap('Archive project…')
    await tap('Archive')
    expect(updateProject).toHaveBeenCalled()
    expect(kept()).toEqual([])
  })
})

describe('adding a column that gets no answer', () => {
  const offlineTwice = () =>
    vi.mocked(createColumn).mockRejectedValueOnce(offline).mockRejectedValueOnce(offline)
  const ids = () => vi.mocked(createColumn).mock.calls.map(([, body]) => body.id)

  async function add(name: string): Promise<void> {
    await view.get('dialog input[id$="new-name"]').setValue(name)
    await view.get('dialog ol + form').trigger('submit')
    await flushPromises()
  }

  it('keeps the form busy when the board is left and opened again meanwhile', async () => {
    vi.mocked(createColumn).mockReturnValue(new Promise(() => undefined))
    await visit()
    await tap('Columns')
    await add('Later')
    await router.push('/projects')
    await flushPromises()
    await router.push(`/projects/${PROJECT_ID}`)
    await flushPromises()
    await tap('Columns')
    expect(button('Adding…').attributes('disabled')).toBeDefined()
    expect(view.get('dialog input[id$="new-name"]').attributes('readonly')).toBeDefined()
    expect(view.get('dialog select[id$="new-category"]').attributes('disabled')).toBeDefined()
    await add('Later')
    expect(createColumn).toHaveBeenCalledTimes(1)
  })

  it('drops the notice when the same column is then added from the form', async () => {
    offlineTwice()
    vi.mocked(createColumn).mockResolvedValue(makeColumnOut({ id: 'new', name: 'Later' }))
    await visit()
    await tap('Columns')
    await view.get('dialog input[id$="new-name"]').setValue('Later')
    await view.get('dialog ol + form').trigger('submit')
    await tap('Close')
    expect(kept()).toEqual([expect.stringContaining('Adding “Later”')])
    await tap('Columns')
    await add('Later')
    expect(kept()).toEqual([])
    expect(new Set(ids()).size).toBe(1)
  })
})

describe('Back with a settings sheet open', () => {
  /** A board reached from the project list, so that there is somewhere to go back to. */
  async function arrive(): Promise<void> {
    await visit('/projects')
    await router.push(`/projects/${PROJECT_ID}`)
    await flushPromises()
  }
  async function goBack(): Promise<void> {
    router.back()
    await flushPromises()
  }
  const isOpen = (): boolean => view.find('dialog[open]').exists()
  const isAsking = (): boolean => view.text().includes('Discard unsaved changes?')
  const onBoard = (): boolean => router.currentRoute.value.path === `/projects/${PROJECT_ID}`
  const newName = () => view.get<HTMLInputElement>('dialog input[id$="new-name"]')
  const renameInput = () => byLabel('Name of column Doing')
  const nameInput = () => view.get<HTMLInputElement>('dialog input[type="text"]')

  it.each(['Columns', 'Project settings'])(
    'closes %s and stays on the board when nothing was typed',
    async (sheet) => {
      await arrive()
      await tap(sheet)
      await goBack()
      expect(isOpen()).toBe(false)
      expect(onBoard()).toBe(true)
      // The next Back leaves, as ever.
      await goBack()
      expect(router.currentRoute.value.path).toBe('/projects')
    },
  )

  it('closes a sheet, too, when Back would show another board', async () => {
    await visit(`/projects/${OTHER_PROJECT_ID}`)
    await router.push(`/projects/${PROJECT_ID}`)
    await flushPromises()
    await tap('Columns')
    await goBack()
    expect(isOpen()).toBe(false)
    expect(onBoard()).toBe(true)
  })

  it('takes the question back before asking about the archive', async () => {
    await arrive()
    await tap('Project settings')
    await nameInput().setValue('Home')
    await tap('Close')
    await tap('Archive project…')
    expect(isAsking()).toBe(false)
  })

  it.each([
    ['Columns', 'a new column name', () => newName().setValue('Later')],
    ['Columns', 'a new name for a column', () => renameInput().setValue('Busy')],
    ['Project settings', 'a project name', () => nameInput().setValue('Home')],
  ])('asks before %s drops %s, on Back and on Close', async (sheet, _, type) => {
    await arrive()
    await tap(sheet)
    await type()
    await goBack()
    expect(isAsking()).toBe(true)
    expect(onBoard()).toBe(true)
    expect(document.activeElement?.textContent).toContain('Keep editing')
    await tap('Keep editing')
    await tap('Close')
    expect(isAsking()).toBe(true)
    // Back again takes the question away, and keeps the text.
    await goBack()
    expect(isAsking()).toBe(false)
    expect(isOpen()).toBe(true)
    await tap('Close')
    await tap('Discard')
    expect(isOpen()).toBe(false)
    expect(onBoard()).toBe(true)
    await tap(sheet)
    await tap('Close')
    expect(isOpen()).toBe(false)
  })

  it('does not ask about names that are on their way, until they are typed over', async () => {
    vi.mocked(updateColumn).mockReturnValue(new Promise(() => undefined))
    vi.mocked(createColumn).mockReturnValue(new Promise(() => undefined))
    await arrive()
    await tap('Columns')
    await renameInput().setValue('Busy')
    await view.get('dialog ol form').trigger('submit')
    await view.findAll('dialog ol form')[1]!.trigger('submit')
    await newName().setValue('Later')
    await view.get('dialog ol + form').trigger('submit')
    await flushPromises()
    await view.get('dialog ol input[aria-label="Name of column Busy"]').setValue('Busier')
    await goBack()
    expect(isAsking()).toBe(true)
    await tap('Keep editing')
    await view.get('dialog ol input[aria-label="Name of column Busy"]').setValue('Busy')
    await goBack()
    expect(isOpen()).toBe(false)
  })

  it('does not ask about a project save on its way, and does once it fails', async () => {
    let fail: (reason: unknown) => void = () => undefined
    vi.mocked(updateProject).mockReturnValue(new Promise((_, reject) => (fail = reject)))
    await arrive()
    await tap('Project settings')
    await nameInput().setValue('Home ')
    await view.get('dialog form').trigger('submit')
    await goBack()
    expect(isOpen()).toBe(false)
    await tap('Project settings')
    await goBack()
    expect(isOpen()).toBe(false)
    fail(offline)
    await flushPromises()

    vi.mocked(updateProject).mockRejectedValue(offline)
    await tap('Project settings')
    await nameInput().setValue('Cabin')
    await view.get('dialog form').trigger('submit')
    await flushPromises()
    await goBack()
    expect(isAsking()).toBe(true)
  })

  it('stops asking when the save it was asking about arrives', async () => {
    let answer: (project: ReturnType<typeof makeProjectOut>) => void = () => undefined
    vi.mocked(updateProject).mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await arrive()
    await tap('Project settings')
    await nameInput().setValue('Home')
    await view.get('dialog form').trigger('submit')
    await nameInput().setValue('Cabin')
    await goBack()
    expect(isAsking()).toBe(true)
    await nameInput().setValue('Home')
    await flushPromises()
    expect(isAsking()).toBe(false)
    answer(makeProjectOut({ name: 'Home' }))
  })

  it('steps back from the archive question first', async () => {
    await arrive()
    await tap('Project settings')
    await tap('Archive project…')
    await goBack()
    expect(buttonNamed('Archive project…')).toBeDefined()
    expect(isOpen()).toBe(true)
  })

  it('lets a signed-out user be sent away with a sheet open', async () => {
    await arrive()
    await tap('Columns')
    await newName().setValue('Later')
    Object.assign(useAuthStore(), { session: null })
    await router.push('/projects')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/projects')
  })
})
