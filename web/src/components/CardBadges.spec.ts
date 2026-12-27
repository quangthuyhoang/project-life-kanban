// Tests for CardBadges: the text the user reads for due date, critical flag and priority.
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import CardBadges from '@/components/CardBadges.vue'

const BASE = {
  dueAt: null,
  critical: false,
  priority: 0,
  timezone: 'America/Chicago',
  now: new Date('2026-12-26T18:00:00Z'),
}
const YESTERDAY = '2026-12-26T05:59:00+00:00'

describe('CardBadges', () => {
  it('renders nothing when there is nothing to show', () => {
    const wrapper = mount(CardBadges, { props: BASE })
    expect(wrapper.text()).toBe('')
    expect(wrapper.find('span').exists()).toBe(false)
  })

  it('shows an overdue due date in words', () => {
    const wrapper = mount(CardBadges, { props: { ...BASE, dueAt: YESTERDAY } })
    expect(wrapper.text()).toBe('Due: Overdue · Dec 25')
  })

  it('shows the date of a completed card without calling it overdue', () => {
    const wrapper = mount(CardBadges, { props: { ...BASE, dueAt: YESTERDAY, isDone: true } })
    expect(wrapper.text()).toBe('Due: Dec 25')
  })

  it('shows the critical flag with its reason', () => {
    const wrapper = mount(CardBadges, {
      props: { ...BASE, critical: true, criticalReason: 'Passport expires' },
    })
    expect(wrapper.text()).toBe('Critical: Passport expires')
  })

  it.each([null, undefined, '   '])('shows plain "Critical" for reason %j', (criticalReason) => {
    const wrapper = mount(CardBadges, { props: { ...BASE, critical: true, criticalReason } })
    expect(wrapper.text()).toBe('Critical')
  })

  it('ignores a reason on a card that is not critical', () => {
    const wrapper = mount(CardBadges, { props: { ...BASE, criticalReason: 'Old reason' } })
    expect(wrapper.text()).toBe('')
  })

  it.each([
    [1, 'Low priority'],
    [2, 'Medium priority'],
    [3, 'High priority'],
  ])('names priority %i', (priority, text) => {
    const wrapper = mount(CardBadges, { props: { ...BASE, priority } })
    expect(wrapper.text()).toBe(text)
  })

  it('updates when the due date changes', async () => {
    const wrapper = mount(CardBadges, { props: { ...BASE, dueAt: YESTERDAY } })
    await wrapper.setProps({ dueAt: '2026-12-28T05:59:00Z' })
    expect(wrapper.text()).toBe('Due: Tomorrow')
  })

  it('turns from Today to Overdue when only now changes', async () => {
    const wrapper = mount(CardBadges, { props: { ...BASE, dueAt: '2026-12-27T05:59:00Z' } })
    expect(wrapper.text()).toBe('Due: Today')
    await wrapper.setProps({ now: new Date('2026-12-27T06:00:00Z') })
    expect(wrapper.text()).toBe('Due: Overdue · Dec 26')
  })

  it('skips an unreadable due date and survives an unknown timezone', () => {
    const bad = mount(CardBadges, { props: { ...BASE, dueAt: 'nonsense', priority: 3 } })
    expect(bad.text()).toBe('High priority')
    const zone = mount(CardBadges, { props: { ...BASE, dueAt: YESTERDAY, timezone: 'nowhere' } })
    expect(zone.text()).toContain('Overdue')
  })
})
