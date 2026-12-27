// Tests for the update toast: what the user sees and that Reload triggers the SW update.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'

const sw = vi.hoisted(() => ({ updateServiceWorker: vi.fn() }))
const needRefresh = ref(false)
const offlineReady = ref(false)
vi.mock('virtual:pwa-register/vue', () => ({
  useRegisterSW: () => ({
    needRefresh,
    offlineReady,
    updateServiceWorker: sw.updateServiceWorker,
  }),
}))

import UpdatePrompt from '@/components/UpdatePrompt.vue'

const PROPS = { props: { aboveTabBar: false } }

beforeEach(() => {
  vi.clearAllMocks()
  needRefresh.value = false
  offlineReady.value = false
  sw.updateServiceWorker.mockResolvedValue(undefined)
})

describe('UpdatePrompt', () => {
  it('shows nothing when there is no update', () => {
    const wrapper = mount(UpdatePrompt, PROPS)
    expect(wrapper.text()).toBe('')
  })

  it('offers a reload when a new version is available', async () => {
    needRefresh.value = true
    const wrapper = mount(UpdatePrompt, PROPS)
    expect(wrapper.text()).toContain('New version available')
    await wrapper.get('button:not([aria-label])').trigger('click')
    expect(sw.updateServiceWorker).toHaveBeenCalledWith(true)
  })

  it('dismisses the prompt without reloading', async () => {
    needRefresh.value = true
    const wrapper = mount(UpdatePrompt, PROPS)
    await wrapper.get('button[aria-label="Dismiss"]').trigger('click')
    expect(wrapper.text()).toBe('')
    expect(sw.updateServiceWorker).not.toHaveBeenCalled()
  })

  it('claims room at the foot of the screen only while it shows', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(62)
    const space = () => document.documentElement.style.getPropertyValue('--update-prompt-space')
    const wrapper = mount(UpdatePrompt, PROPS)
    expect(space()).toBe('')
    needRefresh.value = true
    await nextTick()
    await nextTick()
    expect(space()).toBe('70px')
    await wrapper.get('button[aria-label="Dismiss"]').trigger('click')
    await nextTick()
    expect(space()).toBe('')
  })

  it('tells the user when the app is ready to work offline, without a reload button', () => {
    offlineReady.value = true
    const wrapper = mount(UpdatePrompt, PROPS)
    expect(wrapper.text()).toContain('Ready to work offline')
    expect(wrapper.text()).not.toContain('Reload')
  })

  it('hides the offline-ready message after a few seconds but keeps the update prompt', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mount(UpdatePrompt, PROPS)
      offlineReady.value = true
      await nextTick()
      expect(wrapper.text()).toContain('Ready to work offline')
      needRefresh.value = true
      await vi.advanceTimersByTimeAsync(5000)
      expect(offlineReady.value).toBe(false)
      expect(wrapper.text()).not.toContain('Ready to work offline')
      expect(wrapper.text()).toContain('New version available')
    } finally {
      vi.useRealTimers()
    }
  })
})
