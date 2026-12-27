// Tests for ProjectsView: Supabase list under all four states, independent of /api/me.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  enableAutoUnmount,
  flushPromises,
  mount as mountComponent,
  RouterLinkStub,
} from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  onAuthStateChange: vi.fn(),
}))
const query = vi.hoisted(() => ({ result: vi.fn() }))
const rt = await vi.hoisted(async () =>
  (await import('@/lib/realtime.fixtures')).createFakeRealtime(),
)
vi.mock('@/lib/supabase', () => {
  const chain: Record<string, unknown> = {}
  chain.select = () => chain
  chain.is = () => chain
  chain.order = () => chain
  chain.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
    query.result().then(resolve, reject)
  return { supabase: { ...rt, auth, from: () => chain } }
})
const { getMe, createProject, updateProject, push } = vi.hoisted(() => ({
  getMe: vi.fn(),
  createProject: vi.fn(),
  updateProject: vi.fn(),
  push: vi.fn(),
}))
vi.mock('vue-router', async (original) => ({
  ...(await original<typeof import('vue-router')>()),
  useRouter: () => ({ push }),
}))
vi.mock('@/api/client', () => ({
  getMe,
  createProject,
  updateProject,
  apiErrorCode: () => null,
  describeWriteError: () => 'Something went wrong. Your change was not saved.',
  UserChangedError: class UserChangedError extends Error {},
  ApiError: class ApiError extends Error {
    readonly status: number
    constructor(status: number, message: string) {
      super(message)
      this.status = status
    }
  },
}))

import ProjectsView from '@/views/ProjectsView.vue'
import { RETRY_DELAYS_MS } from '@/composables/useRefreshOnResume'
import { useAuthStore } from '@/stores/auth'
import { useFailuresStore } from '@/stores/failures'
import { useServerStatusStore } from '@/stores/serverStatus'

const INBOX = {
  id: 'p1',
  name: 'Life Inbox',
  color: '#888888',
  icon: null,
  kind: 'inbox',
  is_private_inbox: true,
  archived_at: null,
  project_members: [],
}

function mount(component: typeof ProjectsView): ReturnType<typeof mountComponent> {
  return mountComponent(component, { global: { stubs: { RouterLink: RouterLinkStub } } })
}

async function mountView(): Promise<ReturnType<typeof mount>> {
  const wrapper = mount(ProjectsView)
  await flushPromises()
  return wrapper
}

// Every mounted view listens to the window, so none may outlive its test.
enableAutoUnmount(afterEach)

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open')
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
  auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } })
  getMe.mockResolvedValue({
    id: 'u1',
    email: 'a@b.co',
    display_name: 'Ann',
    avatar_url: null,
    timezone: 'UTC',
  })
  query.result.mockResolvedValue({ data: [INBOX], error: null })
})

describe('ProjectsView', () => {
  it('lists Life Inbox and greets the user by display name', async () => {
    const wrapper = await mountView()
    expect(wrapper.text()).toContain('Life Inbox')
    expect(wrapper.text()).toContain('Hi, Ann')
  })

  it('links each project row to its board', async () => {
    const wrapper = await mountView()
    const link = wrapper.getComponent(RouterLinkStub)
    expect(link.props('to')).toEqual({ name: 'board', params: { projectId: 'p1' } })
    expect(link.text()).toContain('Life Inbox')
  })

  it('still lists projects when /api/me fails', async () => {
    getMe.mockRejectedValue(new Error('down'))
    auth.getSession.mockResolvedValue({
      data: { session: { access_token: 't', user: { email: 'a@b.co' } } },
      error: null,
    })
    await useAuthStore().init()
    const wrapper = await mountView()
    expect(wrapper.text()).toContain('Life Inbox')
    expect(wrapper.text()).toContain('Hi, a@b.co')
  })

  it('shows a loading state before the query resolves', () => {
    query.result.mockReturnValue(new Promise(() => undefined))
    const wrapper = mount(ProjectsView)
    expect(wrapper.get('[role="status"]').text()).toContain('Loading projects')
  })

  it('shows an empty state when there are no projects', async () => {
    query.result.mockResolvedValue({ data: [], error: null })
    const wrapper = await mountView()
    expect(wrapper.text()).toContain('No projects yet')
  })

  it('shows an error with a working Retry when the query fails', async () => {
    query.result.mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
    const wrapper = await mountView()
    expect(wrapper.get('[role="alert"]').text()).toContain('Could not load your projects')
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Life Inbox')
  })

  it('refreshes when the connection returns, without announcing loading', async () => {
    const wrapper = await mountView()
    query.result.mockResolvedValue({ data: [{ ...INBOX, name: 'Renamed' }], error: null })
    window.dispatchEvent(new Event('online'))
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    await flushPromises()
    expect(wrapper.text()).toContain('Renamed')
  })

  it('tries a failed refresh again by itself', async () => {
    vi.useFakeTimers()
    query.result.mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
    const wrapper = await mountView()
    query.result.mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    // Still the error: an automatic attempt must not flash the loading state.
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0] ?? 0)
    expect(wrapper.text()).toContain('Life Inbox')
    vi.useRealTimers()
  })

  it('keeps the list when a load started before it fails afterwards', async () => {
    let fail: (value: unknown) => void = () => undefined
    query.result.mockReturnValueOnce(new Promise((resolve) => (fail = resolve)))
    const wrapper = mount(ProjectsView)
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    fail({ data: null, error: { message: 'late' } })
    await flushPromises()
    expect(wrapper.text()).toContain('Life Inbox')
  })

  it('says it is read-only while the server is offline', async () => {
    const wrapper = mount(ProjectsView)
    useServerStatusStore().report('offline')
    await flushPromises()
    expect(wrapper.text()).toContain('Changes paused: the server is unreachable')
  })

  it('says the server is having trouble when degraded', async () => {
    const wrapper = mount(ProjectsView)
    useServerStatusStore().report('degraded')
    await flushPromises()
    expect(wrapper.text()).toContain('Changes paused: the server is having trouble')
  })

  it("says the sign-in couldn't be verified when the session was rejected", async () => {
    const wrapper = mount(ProjectsView)
    useServerStatusStore().setSessionRejected(true)
    await flushPromises()
    expect(wrapper.text()).toContain("Changes paused: the server couldn't verify your sign-in")
  })
})

describe('ProjectsView archived projects and new ones', () => {
  const OLD = {
    ...INBOX,
    id: 'p2',
    name: 'Old shed',
    is_private_inbox: false,
    archived_at: '2026-12-01T00:00:00Z',
  }
  const member = (role: string) => [{ user_id: 'u1', role }]

  beforeEach(() => {
    Object.assign(useAuthStore(), { session: { user: { id: 'u1', email: 'a@b.co' } } })
  })

  it('lists archived projects apart, collapsed, with Restore for owners only', async () => {
    query.result.mockResolvedValue({
      data: [
        INBOX,
        { ...OLD, project_members: member('owner') },
        { ...OLD, id: 'p3', name: 'Theirs', project_members: member('editor') },
      ],
      error: null,
    })
    const wrapper = await mountView()
    const details = wrapper.get('details')
    expect(details.attributes('open')).toBeUndefined()
    expect(details.get('summary').text()).toBe('Archived (2)')
    expect(details.findAll('li')).toHaveLength(2)
    expect(details.findAll('button').map((b) => b.attributes('aria-label'))).toEqual([
      'Restore Old shed',
    ])
  })

  it('turns New project and Restore off while the server is down, with the reason', async () => {
    query.result.mockResolvedValue({
      data: [{ ...OLD, project_members: member('owner') }],
      error: null,
    })
    const wrapper = await mountView()
    useServerStatusStore().report('offline')
    await flushPromises()
    for (const button of wrapper.findAll('button:not(dialog button)')) {
      expect(button.attributes('disabled')).toBeDefined()
      const reason = wrapper.get(`[id="${button.attributes('aria-describedby')}"]`)
      expect(reason.text()).toContain('unreachable')
    }
  })

  it('restores, and says why next to the project when that fails', async () => {
    query.result.mockResolvedValue({
      data: [{ ...OLD, project_members: member('owner') }],
      error: null,
    })
    updateProject.mockRejectedValueOnce(new Error('boom'))
    const wrapper = await mountView()
    await wrapper.get('[aria-label="Restore Old shed"]').trigger('click')
    await flushPromises()
    expect(updateProject).toHaveBeenCalledWith('p2', { archived: false })
    expect(wrapper.get('details [role="alert"]').text()).toBe(
      'Something went wrong. Your change was not saved.',
    )
  })

  it('sends one restore however fast the button is pressed', async () => {
    query.result.mockResolvedValue({
      data: [{ ...OLD, project_members: member('owner') }],
      error: null,
    })
    let answer: (value: unknown) => void = () => undefined
    updateProject.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const wrapper = await mountView()
    const button = wrapper.get('[aria-label="Restore Old shed"]')
    const presses = [button.trigger('click'), button.trigger('click')]
    await Promise.all(presses)
    answer({ ...OLD, archived_at: null })
    await flushPromises()
    expect(updateProject).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['family', 'To do, Doing, Done'],
    ['business', 'Backlog, To do, In progress, Pending approval, Done'],
  ])('creates from the %s template and opens the new board', async (template, columns) => {
    let answer: (value: unknown) => void = () => undefined
    createProject.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const wrapper = await mountView()
    await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('dialog').text()).toContain(columns)
    await wrapper.get('dialog input[type="text"]').setValue(' Shed ')
    await wrapper.get(`dialog input[value="${template}"]`).setValue()
    await wrapper.get('dialog form').trigger('submit')
    await wrapper.get('dialog form').trigger('submit')
    answer({ ...INBOX, id: 'new', name: 'Shed' })
    await flushPromises()
    // A second create would have been waiting its turn.
    expect(createProject).toHaveBeenCalledTimes(1)
    expect(createProject).toHaveBeenCalledWith({
      name: 'Shed',
      template,
      color: '#6366f1',
      icon: null,
      id: expect.any(String),
    })
    expect(push).toHaveBeenCalledWith({ name: 'board', params: { projectId: 'new' } })
  })

  it('keeps the form and says why when creating fails', async () => {
    createProject.mockRejectedValue(new Error('boom'))
    const wrapper = await mountView()
    await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
    await wrapper.get('dialog input[type="text"]').setValue('Shed')
    await wrapper.get('dialog form').trigger('submit')
    await flushPromises()
    expect(wrapper.get('dialog [role="alert"]').text()).toContain('not saved')
    expect(wrapper.get<HTMLInputElement>('dialog input[type="text"]').element.value).toBe('Shed')
    expect(push).not.toHaveBeenCalled()
  })

  it.each([
    ['the sheet was closed', 'dialog [aria-label="Close"]'],
    ['the screen was left', null],
  ])('still tells of a create that fails after %s', async (_, close) => {
    let fail: (reason: unknown) => void = () => undefined
    createProject.mockReturnValue(new Promise((_, reject) => (fail = reject)))
    const wrapper = await mountView()
    await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
    await wrapper.get('dialog input[type="text"]').setValue('Shed')
    await wrapper.get('dialog form').trigger('submit')
    if (close) await wrapper.get(close).trigger('click')
    else wrapper.unmount()
    fail(new Error('boom'))
    await flushPromises()
    expect(useFailuresStore().list).toMatchObject([{ kind: 'new-project', body: { name: 'Shed' } }])
    expect(useFailuresStore().list[0]?.message).toContain('Creating “Shed”')
  })

  async function createShed(wrapper: Awaited<ReturnType<typeof mountView>>): Promise<void> {
    await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
    await wrapper.get('dialog input[type="text"]').setValue('Shed')
    await wrapper.get('dialog form').trigger('submit')
    await flushPromises()
  }

  it('keeps the form disabled after leaving and returning during a create', async () => {
    createProject.mockReturnValue(new Promise(() => undefined))
    const first = await mountView()
    await createShed(first)
    first.unmount()
    const again = await mountView()
    await createShed(again)
    expect(again.get('dialog button[type="submit"]').text()).toBe('Creating…')
    expect(again.get('dialog button[type="submit"]').attributes('disabled')).toBeDefined()
    expect(again.get('dialog input[type="text"]').attributes('readonly')).toBeDefined()
    expect(again.get('dialog input[value="family"]').element.matches(':disabled')).toBe(true)
    expect(createProject).toHaveBeenCalledTimes(1)
  })

  it('drops the notice when the same project is then created from the form', async () => {
    createProject.mockRejectedValueOnce(new Error('boom'))
    createProject.mockResolvedValue({ ...INBOX, id: 'new', name: 'Shed' })
    const wrapper = await mountView()
    await createShed(wrapper)
    await wrapper.get('dialog [aria-label="Close"]').trigger('click')
    useFailuresStore().report({
      kind: 'new-project',
      body: { name: 'Shed', template: 'family', color: '#6366f1', icon: null },
      message: 'Creating “Shed”: no',
    })
    await createShed(wrapper)
    expect(useFailuresStore().list).toEqual([])
  })

  it('still tells of a restore that fails after the screen was left', async () => {
    query.result.mockResolvedValue({
      data: [{ ...OLD, project_members: member('owner') }],
      error: null,
    })
    let fail: (reason: unknown) => void = () => undefined
    updateProject.mockReturnValue(new Promise((_, reject) => (fail = reject)))
    const wrapper = await mountView()
    await wrapper.get('[aria-label="Restore Old shed"]').trigger('click')
    wrapper.unmount()
    fail(new Error('boom'))
    await flushPromises()
    expect(useFailuresStore().list[0]?.message).toContain('Restoring “Old shed”')
  })

  it('says a slow restore is still running', async () => {
    query.result.mockResolvedValue({
      data: [{ ...OLD, project_members: member('owner') }],
      error: null,
    })
    updateProject.mockReturnValue(new Promise(() => undefined))
    const wrapper = await mountView()
    vi.useFakeTimers()
    await wrapper.get('[aria-label="Restore Old shed"]').trigger('click')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(wrapper.text()).toContain('Saving changes…')
    vi.useRealTimers()
  })

  it('stays put when the sheet was closed before the project was created', async () => {
    let answer: (value: unknown) => void = () => undefined
    createProject.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const wrapper = await mountView()
    await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
    await wrapper.get('dialog input[type="text"]').setValue('Shed')
    await wrapper.get('dialog form').trigger('submit')
    await wrapper.get('dialog [aria-label="Close"]').trigger('click')
    answer({ ...INBOX, id: 'new' })
    await flushPromises()
    expect(push).not.toHaveBeenCalled()
  })

  it('does not pull the user to the board after they left the screen', async () => {
    let answer: (value: unknown) => void = () => undefined
    createProject.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const wrapper = await mountView()
    await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
    await wrapper.get('dialog input[type="text"]').setValue('Shed')
    await wrapper.get('dialog form').trigger('submit')
    wrapper.unmount()
    answer({ ...INBOX, id: 'new' })
    await flushPromises()
    expect(push).not.toHaveBeenCalled()
  })
})

describe('ProjectsView and live changes', () => {
  it('reads the list again when a project changes', async () => {
    Object.assign(useAuthStore(), { session: { user: { id: 'u1' }, access_token: 't' } })
    const wrapper = await mountView()
    query.result.mockResolvedValue({ data: [{ ...INBOX, name: 'Renamed' }], error: null })
    rt.only().emit('projects', 'UPDATE', {})
    await vi.waitFor(() => expect(wrapper.text()).toContain('Renamed'))
  })
})

describe('ProjectsView failing to refresh', () => {
  it('says since when, keeping the list, until a load works again', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-26T12:00:00Z') })
    const wrapper = await mountView()
    query.result.mockResolvedValue({ data: null, error: { message: 'down' } })
    window.dispatchEvent(new Event('online'))
    for (const delay of [1, ...RETRY_DELAYS_MS]) await vi.advanceTimersByTimeAsync(delay)
    await flushPromises()
    expect(wrapper.text()).toContain('Could not refresh. Last updated')
    expect(wrapper.text()).toContain('Life Inbox')
    query.result.mockResolvedValue({ data: [INBOX], error: null })
    await vi.advanceTimersByTimeAsync(30_000)
    await flushPromises()
    expect(wrapper.text()).not.toContain('Last updated')
    vi.useRealTimers()
  })
})
