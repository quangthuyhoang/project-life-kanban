// Tests for ProjectsView: Supabase list under all four states, independent of /api/me.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
vi.mock('@/lib/supabase', () => {
  const chain: Record<string, unknown> = {}
  chain.select = () => chain
  chain.is = () => chain
  chain.order = () => chain
  chain.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
    query.result().then(resolve, reject)
  return { supabase: { auth, from: () => chain } }
})
const getMe = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', () => ({
  getMe,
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
import { useServerStatusStore } from '@/stores/serverStatus'

const INBOX = {
  id: 'p1',
  name: 'Life Inbox',
  color: '#888888',
  icon: null,
  kind: 'inbox',
  is_private_inbox: true,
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
    await wrapper.get('button').trigger('click')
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
