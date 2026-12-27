// Tests for comments and activity on the board, with the real router, stores and sheets.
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
  updateCard: vi.fn(),
  createComment: vi.fn(),
  updateComment: vi.fn(),
}))
// The renderer is loaded lazily in the app; here it is there at once.
vi.mock('@/components/CardNotesLazy', async () => ({
  default: (await import('@/components/CardNotes.vue')).default,
}))

import { ApiError, createComment, getMe, updateComment, UserChangedError } from '@/api/client'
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
  PROJECT_ID,
} from '@/stores/board.fixtures'
import type { Comment } from '@/api/types'
import type { CommentRow } from '@/stores/comments'

const BOARD = `/projects/${PROJECT_ID}`
const CARD = `${BOARD}?card=${CARD_ID}`
const offline = new ApiError(0, 'Network error')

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

async function visit(path: string = CARD): Promise<void> {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/projects/:projectId', component: BoardView, props: true },
      { path: '/projects', component: { render: () => h('p', 'all projects') } },
    ],
  })
  await router.push(BOARD)
  await router.push(path)
  view = mount(defineComponent({ render: () => [h(FailureCentre), h(RouterView)] }), {
    global: { plugins: [router] },
    attachTo: document.body,
  })
  await flushPromises()
}

function row(overrides: Partial<CommentRow> = {}): CommentRow & Record<string, unknown> {
  return {
    id: 'm1',
    card_id: CARD_ID,
    author_type: 'user',
    author_id: 'u2',
    kind: 'note',
    body: 'Theirs',
    created_at: '2026-12-01T10:00:00+00:00',
    updated_at: '2026-12-01T10:00:00+00:00',
    profiles: { display_name: 'Ben' },
    ...overrides,
  }
}

function saved(id: string, body: string, overrides: Partial<Comment> = {}): Comment {
  return {
    id,
    project_id: PROJECT_ID,
    card_id: CARD_ID,
    author_type: 'user',
    author_id: 'u1',
    kind: 'note',
    body,
    created_at: '2026-12-02T10:00:00Z',
    updated_at: '2026-12-02T10:00:00Z',
    ...overrides,
  }
}

/** Posts answer as the server would. */
function serverAccepts(): void {
  vi.mocked(createComment).mockImplementation((_card, body) =>
    Promise.resolve(saved(body.id ?? '', body.body)),
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

const isOpen = (): boolean => view.find('dialog[open]').exists()
/** The open sheet; the board has more than one kind. */
const dialog = () => view.get(isOpen() ? 'dialog[open]' : 'dialog')
const button = (text: string) => {
  const found = view.findAll('button').find((b) => b.text() === text)
  if (!found) throw new Error(`no button "${text}" in: ${view.text()}`)
  return found
}
const has = (text: string): boolean => view.findAll('button').some((b) => b.text() === text)
const textbox = (label: string) => {
  const found = view.findAll('label').find((l) => l.text() === label)
  if (!found) throw new Error(`no field "${label}" in: ${view.text()}`)
  return view.get<HTMLTextAreaElement>(`[id="${found.attributes('for')}"]`)
}
const box = () => textbox('Add a comment')
const commentTexts = (): string[] => view.findAll('dialog ol li .card-notes').map((c) => c.text())
const notSaved = () => view.find('section[aria-label="Not saved"]')

async function tap(text: string): Promise<void> {
  await button(text).trigger('click')
  await flushPromises()
}

async function post(text: string): Promise<void> {
  await box().setValue(text)
  await box()
    .element.closest('form')!
    .dispatchEvent(new Event('submit', { cancelable: true }))
  await flushPromises()
}

async function closeSheet(): Promise<void> {
  await view.get('button[aria-label="Close"]').trigger('click')
  await flushPromises()
}

async function reopen(): Promise<void> {
  await router.push(CARD)
  await flushPromises()
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  db.reset()
  db.tables.projects = [{ ...makeProject() }]
  db.tables.project_members = [makeMember('u1', 'Ann'), makeMember('u2', 'Ben', 'editor')]
  db.tables.board_columns = [
    makeColumn(),
    makeColumn({ id: 'done', name: 'Done', category: 'done', position: 2 }),
  ]
  db.tables.cards = [{ ...makeFullCard() }]
  db.tables.comments = [row()]
  vi.mocked(getMe).mockResolvedValue({
    id: 'u1',
    email: null,
    display_name: 'Ann',
    avatar_url: null,
    timezone: 'UTC',
  })
  Object.assign(useAuthStore(), { session: { user: { id: 'u1' } } })
})

describe('reading comments', () => {
  it('lists them oldest first with author, time and whether edited', async () => {
    db.tables.comments = [
      row({ id: 'm1', body: 'First' }),
      row({
        id: 'm2',
        body: 'Summary',
        author_type: 'claude',
        author_id: 'u1',
        updated_at: '2026-12-01T11:00:00+00:00',
      }),
      row({ id: 'm3', body: 'Orphan', author_id: null, profiles: null }),
      row({ id: 'm4', body: 'Left', author_id: 'u9', profiles: null }),
    ]
    await visit()
    const items = view.findAll('dialog ol li').map((li) => li.text())
    expect(items).toHaveLength(4)
    expect(items[0]).toContain('Ben')
    expect(items[0]).not.toContain('edited')
    expect(items[1]).toContain('Claude')
    expect(items[1]).toContain('edited')
    expect(items[2]).toContain('Deleted user')
    expect(items[3]).toContain('A former member')
    expect(view.get('dialog ol li time').text()).toContain('Dec 1')
    expect(dialog().text()).toContain('Comments (4)')
    // Claude's note is Claude's, not one of one's own to edit.
    expect(has('Edit')).toBe(false)
  })

  it('shows text with line breaks and safe links only', async () => {
    db.tables.comments = [
      row({ body: 'one\ntwo https://example.com <img src=x> [x](javascript:alert(1))' }),
    ]
    await visit()
    const body = view.get('dialog ol li .card-notes')
    expect(body.find('br').exists()).toBe(true)
    expect(body.findAll('a').map((a) => a.attributes('href'))).toEqual(['https://example.com'])
    expect(body.find('img').exists()).toBe(false)
  })

  it('does not hold up the fields, and says when there are none', async () => {
    const read = deferred<{ data: unknown; error: null; count: number }>()
    db.intercept = (request) => (request.table === 'comments' ? read.promise : null)
    await visit()
    expect(textbox('Title')).toBeTruthy()
    expect(dialog().text()).toContain('Loading comments…')
    read.resolve({ data: [], error: null, count: 0 })
    await flushPromises()
    expect(dialog().text()).toContain('No comments yet.')
  })

  it('offers Retry after a failed load, and keeps what was loaded when a refresh fails', async () => {
    let isDown = true
    db.intercept = (request) =>
      request.table === 'comments' && isDown
        ? Promise.resolve({ data: null, error: new Error('down'), count: null })
        : null
    await visit()
    expect(dialog().text()).toContain('Could not load the comments.')
    isDown = false
    await tap('Retry')
    expect(commentTexts()).toEqual(['Theirs'])

    isDown = true
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(commentTexts()).toEqual(['Theirs'])
    expect(dialog().text()).not.toContain('Could not load the comments.')

    await closeSheet()
    await reopen()
    expect(commentTexts()).toEqual(['Theirs'])
  })

  it('reads again when the app is resumed', async () => {
    await visit()
    db.tables.comments = [row(), row({ id: 'm2', body: 'Newer' })]
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(commentTexts()).toEqual(['Theirs', 'Newer'])
  })
})

describe('posting', () => {
  it('shows the comment at once, sends it under its own id and empties the box', async () => {
    const answer = deferred<Comment>()
    vi.mocked(createComment).mockReturnValue(answer.promise)
    await visit()
    await post('  Mine  ')
    expect(commentTexts()).toEqual(['Theirs', 'Mine'])
    expect(dialog().text()).toContain('Sending…')
    expect(box().element.value).toBe('')
    const [cardId, body] = vi.mocked(createComment).mock.calls[0]!
    expect(cardId).toBe(CARD_ID)
    expect(body.body).toBe('Mine')
    expect(body.id).toMatch(/^[0-9a-f-]{36}$/)

    answer.resolve(saved(body.id!, 'Mine'))
    await flushPromises()
    expect(commentTexts()).toEqual(['Theirs', 'Mine'])
    expect(dialog().text()).not.toContain('Sending…')
    expect(dialog().text()).toContain('Ann')
    expect(has('Edit')).toBe(true)
  })

  it('sends one at a time, in order', async () => {
    const first = deferred<Comment>()
    vi.mocked(createComment).mockReturnValueOnce(first.promise)
    await visit()
    await post('one')
    await post('two')
    expect(createComment).toHaveBeenCalledTimes(1)
    expect(commentTexts()).toEqual(['Theirs', 'one', 'two'])
    vi.mocked(createComment).mockReturnValueOnce(deferred<Comment>().promise)
    first.resolve(saved(vi.mocked(createComment).mock.calls[0]![1].id!, 'one'))
    await flushPromises()
    expect(createComment).toHaveBeenCalledTimes(2)
  })

  it('keeps an answer over a read that started before it', async () => {
    await visit()
    const stale = deferred<{ data: unknown; error: null; count: number }>()
    db.intercept = (request) => (request.table === 'comments' ? stale.promise : null)
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    serverAccepts()
    await post('Mine')
    stale.resolve({ data: [row()], error: null, count: 1 })
    await flushPromises()
    expect(commentTexts()).toEqual(['Theirs', 'Mine'])
  })

  it('counts an unanswered post as saved when the server has it', async () => {
    vi.mocked(createComment).mockImplementation((_card, body) => {
      const created_at = '2026-12-02T10:00:00+00:00'
      db.tables.comments!.push(row({ id: body.id!, body: body.body, author_id: 'u1', created_at }))
      return Promise.reject(offline)
    })
    await visit()
    await post('Mine')
    expect(commentTexts()).toEqual(['Theirs', 'Mine'])
    expect(box().element.value).toBe('')
    expect(dialog().text()).not.toContain('may not have been saved')
    expect(notSaved().exists()).toBe(false)
  })

  it('puts the text back after a failure and sends the same text under the same id', async () => {
    vi.mocked(createComment).mockRejectedValueOnce(offline)
    await visit()
    await post('Mine')
    expect(box().element.value).toBe('Mine')
    expect(commentTexts()).toEqual(['Theirs'])
    expect(dialog().text()).toContain('may not have been saved')
    expect(notSaved().exists()).toBe(false)

    serverAccepts()
    await post('Mine')
    const ids = vi.mocked(createComment).mock.calls.map(([, body]) => body.id)
    expect(ids[1]).toBe(ids[0])
    expect(commentTexts()).toEqual(['Theirs', 'Mine'])
  })

  it('sends changed text under a new id', async () => {
    vi.mocked(createComment).mockRejectedValueOnce(offline)
    await visit()
    await post('Mine')
    serverAccepts()
    await post('Mine, better')
    const ids = vi.mocked(createComment).mock.calls.map(([, body]) => body.id)
    expect(ids[1]).not.toBe(ids[0])
  })

  it('empties the box when a later read shows the post did arrive', async () => {
    vi.mocked(createComment).mockRejectedValueOnce(offline)
    await visit()
    await post('Mine')
    const id = vi.mocked(createComment).mock.calls[0]![1].id!
    db.tables.comments!.push(row({ id, body: 'Mine', author_id: 'u1' }))
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(box().element.value).toBe('')
    expect(dialog().text()).not.toContain('may not have been saved')
  })

  it('keeps both texts when something new was typed before the failure', async () => {
    const answer = deferred<Comment>()
    vi.mocked(createComment).mockReturnValue(answer.promise)
    await visit()
    await post('First')
    await box().setValue('Second')
    answer.reject(new ApiError(503, 'busy'))
    await flushPromises()
    expect(box().element.value).toBe('First\n\nSecond')
  })

  it('puts two failed posts back in the order they were made', async () => {
    const first = deferred<Comment>()
    const second = deferred<Comment>()
    const answers = vi.mocked(createComment)
    answers.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await visit()
    await post('one')
    await post('two')
    await box().setValue('three')
    first.reject(new ApiError(503, 'busy'))
    await flushPromises()
    second.reject(new ApiError(503, 'busy'))
    await flushPromises()
    expect(box().element.value).toBe('one\n\ntwo\n\nthree')
    serverAccepts()
    await post(box().element.value)
    const [, last] = vi.mocked(createComment).mock.calls.at(-1)!
    expect(last.id).not.toBe(vi.mocked(createComment).mock.calls[1]![1].id)
  })

  it('opens the closed comments for a failure, and says it with the discard question', async () => {
    const answer = deferred<Comment>()
    vi.mocked(createComment).mockReturnValue(answer.promise)
    await visit()
    await post('Mine')
    const heading = view.get('button[aria-controls$="-comments"]')
    await heading.trigger('click')
    expect(heading.attributes('aria-expanded')).toBe('false')
    answer.reject(new ApiError(503, 'busy'))
    await flushPromises()
    expect(heading.attributes('aria-expanded')).toBe('true')
    await closeSheet()
    expect(view.get('footer').text()).toContain('was not posted')
    expect(view.get('footer').text()).toContain('Discard unsaved changes?')
  })

  it('does not take over a failure that is being tried again', async () => {
    const first = deferred<Comment>()
    vi.mocked(createComment).mockReturnValueOnce(first.promise)
    await visit()
    await post('Mine')
    await closeSheet()
    first.reject(offline)
    await flushPromises()
    const again = deferred<Comment>()
    vi.mocked(createComment).mockReturnValueOnce(again.promise)
    useServerStatusStore().report('online')
    await flushPromises()
    await tap('Try again')
    await reopen()
    expect(box().element.value).toBe('')
    expect(useFailuresStore().list).toHaveLength(1)
  })

  it('says nothing when the user has changed', async () => {
    vi.mocked(createComment).mockRejectedValue(new UserChangedError())
    await visit()
    await post('Mine')
    expect(useFailuresStore().list).toEqual([])
    expect(box().element.value).toBe('')
  })

  it('refuses more than 4000 characters, counted as the server counts them', async () => {
    await visit()
    await box().setValue('😀'.repeat(4000))
    expect(button('Post comment').element.disabled).toBe(false)
    await box().setValue('a'.repeat(4001))
    expect(button('Post comment').element.disabled).toBe(true)
    expect(dialog().text()).toContain('at most 4000 characters')
  })

  it('lets a viewer comment', async () => {
    db.tables.project_members = [makeMember('u1', 'Ann', 'viewer')]
    serverAccepts()
    await visit()
    await post('Mine')
    expect(commentTexts()).toEqual(['Theirs', 'Mine'])
  })

  it.each([
    ['paused', 'Changes paused: the server is unreachable.'],
    ['archived', 'Changes paused: this project is archived.'],
  ])('is off with the reason while %s', async (state, reason) => {
    db.tables.comments = [row({ author_id: 'u1' })]
    if (state === 'archived') {
      db.tables.projects = [{ ...makeProject({ archived_at: '2026-12-01T00:00:00Z' }) }]
    } else useServerStatusStore().report('offline')
    await visit()
    expect(box().element.readOnly).toBe(true)
    expect(box().element.closest('form')!.textContent).toContain(reason)
    expect(button('Post comment').element.disabled).toBe(true)
    expect(has('Edit')).toBe(false)
    await post('Mine')
    expect(createComment).not.toHaveBeenCalled()
  })
})

describe('typed text', () => {
  it('asks before closing, and Discard throws it away', async () => {
    await visit()
    await box().setValue('Half a thought')
    await closeSheet()
    expect(dialog().text()).toContain('Discard unsaved changes?')
    await tap('Keep editing')
    expect(box().element.value).toBe('Half a thought')
    await closeSheet()
    await tap('Discard')
    expect(isOpen()).toBe(false)
    await reopen()
    expect(box().element.value).toBe('')
  })

  it('survives looking at the columns', async () => {
    await visit()
    await box().setValue('Half a thought')
    await tap('Move to…')
    await view.get('button[aria-label="Close"]').trigger('click')
    await flushPromises()
    expect(box().element.value).toBe('Half a thought')
  })

  it('does not ask once posted, but the browser does while it is on its way', async () => {
    const answer = deferred<Comment>()
    vi.mocked(createComment).mockReturnValue(answer.promise)
    const asks = (): boolean => {
      const leaving = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(leaving)
      return leaving.defaultPrevented
    }
    await visit()
    expect(asks()).toBe(false)
    await post('Mine')
    expect(asks()).toBe(true)
    await closeSheet()
    expect(isOpen()).toBe(false)
    answer.resolve(saved(vi.mocked(createComment).mock.calls[0]![1].id!, 'Mine'))
    await flushPromises()
    expect(asks()).toBe(false)
  })
})

describe('a post that fails after the sheet has gone', () => {
  async function failOutOfSight(): Promise<string> {
    const answer = deferred<Comment>()
    vi.mocked(createComment).mockReturnValueOnce(answer.promise)
    await visit()
    await post('Mine')
    await closeSheet()
    answer.reject(offline)
    await flushPromises()
    return vi.mocked(createComment).mock.calls[0]![1].id!
  }

  it('is listed with the text, and Try again sends it under the same id', async () => {
    const id = await failOutOfSight()
    expect(notSaved().text()).toContain('Your comment on “Fix the gate” was not posted.')
    expect(notSaved().text()).toContain('Mine')
    serverAccepts()
    await tap('Try again')
    expect(vi.mocked(createComment).mock.calls[1]![1]).toEqual({ id, body: 'Mine' })
    expect(notSaved().exists()).toBe(false)
  })

  it('stays listed with the new reason when Try again fails', async () => {
    await failOutOfSight()
    vi.mocked(createComment).mockRejectedValue(
      new ApiError(409, 'no', { code: 'project_archived' }),
    )
    await tap('Try again')
    expect(notSaved().text()).toContain('The project is archived.')
    expect(useFailuresStore().list).toHaveLength(1)
  })

  it('goes back into the box when the card is opened', async () => {
    await failOutOfSight()
    await tap('Open card')
    expect(box().element.value).toBe('Mine')
    expect(dialog().text()).toContain('was not posted')
    expect(notSaved().exists()).toBe(false)
  })
})

describe('editing one’s own comment', () => {
  beforeEach(() => {
    db.tables.comments = [row({ id: 'm0', body: 'Old', author_id: 'u1' }), row()]
  })

  async function edit(text: string): Promise<void> {
    await tap('Edit')
    await textbox('Edit your comment').setValue(text)
  }

  it('is offered only on one’s own', async () => {
    await visit()
    expect(view.findAll('button').filter((b) => b.text() === 'Edit')).toHaveLength(1)
  })

  async function submitEdit(): Promise<void> {
    const form = textbox('Edit your comment').element.closest('form')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
  }

  it('shows the new text at once and marks it edited', async () => {
    const answer = deferred<Comment>()
    vi.mocked(updateComment).mockReturnValue(answer.promise)
    await visit()
    await edit('New')
    await submitEdit()
    expect(commentTexts()).toEqual(['New', 'Theirs'])
    expect(updateComment).toHaveBeenCalledWith('m0', { body: 'New' })
    answer.resolve(
      saved('m0', 'New', {
        created_at: '2026-12-01T10:00:00Z',
        updated_at: '2026-12-03T10:00:00Z',
      }),
    )
    await flushPromises()
    expect(view.get('dialog ol li').text()).toContain('edited')
  })

  it('sends nothing when nothing changed', async () => {
    await visit()
    await tap('Edit')
    await submitEdit()
    expect(updateComment).not.toHaveBeenCalled()
  })

  it('asks before closing over a changed edit', async () => {
    await visit()
    await edit('New')
    await closeSheet()
    expect(dialog().text()).toContain('Discard unsaved changes?')
  })

  it('reopens the editor with the typed text after a failure', async () => {
    vi.mocked(updateComment).mockRejectedValue(offline)
    await visit()
    await edit('New')
    await submitEdit()
    expect(textbox('Edit your comment').element.value).toBe('New')
    expect(dialog().text()).toContain('may not have been saved')
  })

  it('counts an unanswered edit as saved when the server has it', async () => {
    vi.mocked(updateComment).mockImplementation(() => {
      db.tables.comments![0] = row({ id: 'm0', body: 'New', author_id: 'u1' })
      return Promise.reject(offline)
    })
    await visit()
    await edit('New')
    await submitEdit()
    expect(commentTexts()).toEqual(['New', 'Theirs'])
    expect(dialog().text()).not.toContain('may not have been saved')
  })

  it('warns when the comment has changed under the editor', async () => {
    await visit()
    await edit('Mine')
    db.tables.comments![0] = row({
      id: 'm0',
      body: 'From my other phone',
      author_id: 'u1',
      updated_at: '2026-12-03T10:00:00+00:00',
    })
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(dialog().text()).toContain('changed somewhere else')
    expect(dialog().text()).toContain('From my other phone')
    expect(textbox('Edit your comment').element.value).toBe('Mine')
  })

  async function failEditOutOfSight(): Promise<void> {
    const answer = deferred<Comment>()
    vi.mocked(updateComment).mockReturnValueOnce(answer.promise)
    await visit()
    await edit('New')
    await submitEdit()
    await closeSheet()
    answer.reject(offline)
    await flushPromises()
  }

  it('can be tried again from the list', async () => {
    await failEditOutOfSight()
    expect(notSaved().text()).toContain('was not saved')
    vi.mocked(updateComment).mockResolvedValue(saved('m0', 'New'))
    await tap('Try again')
    expect(updateComment).toHaveBeenLastCalledWith('m0', { body: 'New' })
    expect(notSaved().exists()).toBe(false)
  })

  it('is not sent again when the server turns out to have it', async () => {
    await failEditOutOfSight()
    db.tables.comments![0] = row({ id: 'm0', body: 'New', author_id: 'u1' })
    await tap('Try again')
    expect(updateComment).toHaveBeenCalledTimes(1)
    expect(notSaved().exists()).toBe(false)
  })

  it('is not tried again over a later change', async () => {
    await failEditOutOfSight()
    db.tables.comments![0] = row({ id: 'm0', body: 'Changed since', author_id: 'u1' })
    await tap('Try again')
    expect(updateComment).toHaveBeenCalledTimes(1)
    expect(notSaved().text()).toContain('changed since')
  })

  it('goes back into the editor when the card is opened', async () => {
    await failEditOutOfSight()
    await tap('Open card')
    expect(textbox('Edit your comment').element.value).toBe('New')
  })
})

describe('activity', () => {
  const event = (id: number, overrides: object = {}) => ({
    id,
    project_id: PROJECT_ID,
    card_id: CARD_ID,
    actor_id: 'u2',
    origin: 'user',
    kind: 'moved',
    diff: { column_id: { from: 'todo', to: 'done' } },
    created_at: '2026-12-01T10:00:00+00:00',
    profiles: { display_name: 'Ben' },
    cards: { title: 'Fix the gate' },
    ...overrides,
  })
  const reads = () => db.requests.filter((request) => request.table === 'card_events')
  const lines = () => view.findAll('dialog ol li p.wrap-anywhere').map((p) => p.text())

  it('is read only when opened, newest first, leaving out reorders in the query', async () => {
    db.tables.card_events = [event(1, { kind: 'created', diff: {} }), event(2)]
    db.tables.comments = []
    await visit()
    expect(reads()).toEqual([])
    await view.get('button[aria-controls$="-activity"]').trigger('click')
    await flushPromises()
    expect(lines()).toEqual(['Ben moved this from To do to Done', 'Ben added this'])
    expect(reads()[0]?.other).toContain('kind.neq.moved,diff->column_id.not.is.null')
  })

  it('pages by id and ends', async () => {
    db.tables.card_events = Array.from({ length: 30 }, (_, i) => event(i + 1))
    await visit(BOARD)
    await tap('Activity')
    expect(lines()).toHaveLength(25)
    // Something newer arrives between the pages: the next page does not shift.
    db.tables.card_events.push(event(31))
    await tap('Show more')
    expect(lines()).toHaveLength(30)
    expect(reads().at(-1)?.below).toEqual({ id: 6 })
    expect(has('Show more')).toBe(false)
  })

  it('names the card in the project’s list, for a viewer too', async () => {
    db.tables.project_members = [makeMember('u1', 'Ann', 'viewer')]
    db.tables.card_events = [event(1)]
    await visit(BOARD)
    await tap('Activity')
    expect(lines()).toEqual(['Ben moved “Fix the gate” from To do to Done'])
  })

  it('has empty, error and Retry states, and keeps what was loaded', async () => {
    let isDown = true
    db.intercept = (request) =>
      request.table === 'card_events' && isDown
        ? Promise.resolve({ data: null, error: new Error('down'), count: null })
        : null
    await visit(BOARD)
    await tap('Activity')
    expect(dialog().text()).toContain('Could not load the activity.')
    isDown = false
    await tap('Retry')
    expect(dialog().text()).toContain('No activity yet.')
    db.tables.card_events = [event(1)]
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(lines()).toHaveLength(1)
    isDown = true
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(lines()).toHaveLength(1)
  })

  it('says when more could not be loaded and keeps the button', async () => {
    db.tables.card_events = Array.from({ length: 30 }, (_, i) => event(i + 1))
    await visit(BOARD)
    await tap('Activity')
    db.intercept = (request) =>
      request.table === 'card_events'
        ? Promise.resolve({ data: null, error: new Error('down'), count: null })
        : null
    await tap('Show more')
    expect(dialog().text()).toContain('Could not load more.')
    expect(lines()).toHaveLength(25)
    expect(button('Show more').element.disabled).toBe(false)
  })

  it('keeps older pages over a refresh that joins up with them, and drops them otherwise', async () => {
    db.tables.card_events = Array.from({ length: 30 }, (_, i) => event(i + 1))
    await visit(BOARD)
    await tap('Activity')
    await tap('Show more')
    db.tables.card_events.push(event(31))
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(lines()).toHaveLength(31)
    expect(has('Show more')).toBe(false)

    db.tables.card_events.push(...Array.from({ length: 40 }, (_, i) => event(i + 40)))
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(lines()).toHaveLength(25)
    expect(has('Show more')).toBe(true)
  })

  it('shows a new comment in the card’s open activity', async () => {
    db.tables.card_events = [event(1)]
    serverAccepts()
    await visit()
    await view.get('button[aria-controls$="-activity"]').trigger('click')
    await flushPromises()
    db.tables.card_events.push(event(2, { kind: 'commented', diff: {} }))
    await post('Mine')
    expect(view.text()).toContain('Ben commented on this')
  })

  it('is closed by Back, which stays on the board', async () => {
    await visit(BOARD)
    await router.push('/projects')
    await router.push(BOARD)
    await flushPromises()
    await tap('Activity')
    expect(view.findAll('dialog[open]')).toHaveLength(1)
    router.back()
    await flushPromises()
    expect(view.findAll('dialog[open]')).toHaveLength(0)
    expect(router.currentRoute.value.path).toBe(BOARD)
  })
})
