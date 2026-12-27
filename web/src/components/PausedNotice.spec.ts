// Tests for PausedNotice: the sentence shown, and nothing without a reason.
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import PausedNotice from '@/components/PausedNotice.vue'

describe('PausedNotice', () => {
  it('says why changes are paused', () => {
    const wrapper = mount(PausedNotice, { props: { reason: 'the server is unreachable' } })
    expect(wrapper.text()).toBe('Changes paused: the server is unreachable.')
  })

  it('renders nothing without a reason', () => {
    const wrapper = mount(PausedNotice, { props: { reason: null } })
    expect(wrapper.text()).toBe('')
    expect(wrapper.find('p').exists()).toBe(false)
  })
})
