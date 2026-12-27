// Tests for AppShell: tabs with aria-current, offline banner, and the avatar menu behaviour.
import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import AppShell from '@/components/AppShell.vue'

async function mountShell(
  path: string,
  status: 'online' | 'offline' | 'degraded' = 'online',
  extra: { isFullHeight?: boolean; parentTab?: string } = {},
) {
  const stub = { template: '<div />' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['today', 'projects', 'projects/p1', 'projects/p2', 'settings'].map((name) => ({
      path: `/${name}`,
      component: stub,
    })),
  })
  await router.push(path)
  return mount(AppShell, {
    attachTo: document.body,
    props: {
      userLabel: 'Ann',
      avatarUrl: null,
      serverStatus: status,
      isSessionRejected: false,
      ...extra,
    },
    slots: { default: '<p>content</p>' },
    global: { plugins: [router] },
  })
}

describe('AppShell', () => {
  it('renders the three tabs and marks only the active one with aria-current', async () => {
    const wrapper = await mountShell('/projects')
    const tabs = wrapper.get('nav[aria-label="Main"]').findAll('a')
    expect(tabs.map((tab) => tab.text())).toEqual(['Today', 'Projects', 'Settings'])
    expect(tabs.map((tab) => tab.attributes('aria-current'))).toEqual([
      undefined,
      'page',
      undefined,
    ])
    wrapper.unmount()
  })

  it('marks the parent tab as current, but not as the current page', async () => {
    const wrapper = await mountShell('/projects/p1', 'online', { parentTab: '/projects' })
    const tabs = wrapper.get('nav[aria-label="Main"]').findAll('a')
    expect(tabs.map((tab) => tab.attributes('aria-current'))).toEqual([
      undefined,
      'true',
      undefined,
    ])
    expect(tabs[1]?.classes()).toContain('font-semibold')
    wrapper.unmount()
  })

  it('scrolls main back to the top for a new path, not for a new query or hash', async () => {
    const wrapper = await mountShell('/projects/p1')
    const router = wrapper.vm.$router
    const main = wrapper.get('main').element
    main.scrollTop = 100
    await router.push('/projects/p1?card=1')
    await router.push('/projects/p1#done')
    expect(main.scrollTop).toBe(100)
    await router.push('/projects/p2')
    expect(main.scrollTop).toBe(0)
    wrapper.unmount()
  })

  it('renders the routed content', async () => {
    const wrapper = await mountShell('/today')
    expect(wrapper.text()).toContain('content')
    wrapper.unmount()
  })

  it('shows the offline banner with Retry that emits retry', async () => {
    const wrapper = await mountShell('/today', 'offline')
    expect(wrapper.get('[role="status"]').text()).toContain('Home server unreachable')
    await wrapper.get('[role="status"] button').trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
    wrapper.unmount()
  })

  it('shows a degraded banner that says changes are paused', async () => {
    const wrapper = await mountShell('/today', 'degraded')
    expect(wrapper.get('[role="status"]').text()).toContain('changes are paused')
    wrapper.unmount()
  })

  it('shows the offline banner as server-unreachable, not device-offline', async () => {
    const wrapper = await mountShell('/today', 'offline')
    expect(wrapper.get('[role="status"]').text()).toContain('Home server unreachable')
    wrapper.unmount()
  })

  it('shows no banner text when online', async () => {
    const wrapper = await mountShell('/today')
    expect(wrapper.get('[role="status"]').text()).toBe('')
    wrapper.unmount()
  })

  it('opens the avatar menu, closes on Escape and returns focus to the button', async () => {
    const wrapper = await mountShell('/today')
    const button = wrapper.get('button[aria-haspopup="menu"]')
    await button.trigger('click')
    await flushPromises()
    expect(button.attributes('aria-expanded')).toBe('true')
    const items = wrapper.findAll('[role="menuitem"]').map((item) => item.text())
    expect(items).toEqual(['Settings', 'Sign out'])
    await wrapper.get('[role="menu"]').trigger('keydown', { key: 'Escape' })
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)
    expect(document.activeElement).toBe(button.element)
    wrapper.unmount()
  })

  it('emits signOut from the menu', async () => {
    const wrapper = await mountShell('/today')
    await wrapper.get('button[aria-haspopup="menu"]').trigger('click')
    const signOut = wrapper.findAll('[role="menuitem"]').find((item) => item.text() === 'Sign out')
    await signOut?.trigger('click')
    expect(wrapper.emitted('signOut')).toHaveLength(1)
    wrapper.unmount()
  })
})
