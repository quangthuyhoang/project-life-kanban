// Tests for SettingsView: the session-rejected message and the effective server status.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const getMe = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', () => ({
  getMe,
  ApiError: class ApiError extends Error {
    readonly status: number
    readonly isSessionRejected: boolean
    constructor(status: number, message: string, _detail?: unknown, isSessionRejected = false) {
      super(message)
      this.status = status
      this.isSessionRejected = isSessionRejected
    }
  },
}))
vi.mock('@/config', () => ({ config: { apiBaseUrl: 'http://api.test' } }))
vi.mock('@/composables/useSignOut', () => ({
  useSignOut: () => ({ signOut: vi.fn(), errorMessage: ref(null) }),
}))

import { ApiError } from '@/api/client'
import SettingsView from '@/views/SettingsView.vue'
import { useServerStatusStore } from '@/stores/serverStatus'

beforeEach(() => setActivePinia(createPinia()))

describe('SettingsView', () => {
  it('explains a rejected session and shows the status as Degraded despite /health online', async () => {
    getMe.mockRejectedValue(new ApiError(401, 'x', undefined, true))
    const serverStatus = useServerStatusStore()
    serverStatus.report('online')
    serverStatus.setSessionRejected(true)
    const wrapper = mount(SettingsView)
    await flushPromises()
    expect(wrapper.text()).toContain("The server couldn't verify your sign-in. Changes are paused.")
    expect(wrapper.text()).toContain('Degraded')
    expect(wrapper.text()).not.toContain('Online')
  })

  it('does not show the sign-in message for an ordinary load failure', async () => {
    getMe.mockRejectedValue(new ApiError(503, 'x'))
    const wrapper = mount(SettingsView)
    await flushPromises()
    expect(wrapper.text()).not.toContain("couldn't verify your sign-in")
  })
})
