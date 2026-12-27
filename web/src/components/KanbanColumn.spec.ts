// Tests for KanbanColumn: the card list's tab stop follows whether it overflows.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import KanbanColumn from '@/components/KanbanColumn.vue'
import { makeCard, makeColumn } from '@/stores/board.fixtures'

const CARD_HEIGHT = 100
const LIST_HEIGHT = 250

afterEach(() => {
  vi.restoreAllMocks()
})

describe('KanbanColumn', () => {
  it('updates the tab stop when cards change without the list resizing', async () => {
    // jsdom has no layout: the list is a fixed height and its content grows with the cards.
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(LIST_HEIGHT)
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return this.children.length * CARD_HEIGHT
    })
    const cards = ['c1', 'c2', 'c3'].map((id) => makeCard({ id }))
    const wrapper = mount(KanbanColumn, {
      props: { column: makeColumn(), cards: cards.slice(0, 2), timezone: 'UTC', now: new Date() },
    })
    await flushPromises()
    expect(wrapper.get('ul').attributes('tabindex')).toBeUndefined()

    await wrapper.setProps({ cards })
    await flushPromises()
    expect(wrapper.get('ul').attributes('tabindex')).toBe('0')

    await wrapper.setProps({ cards: cards.slice(0, 2) })
    await flushPromises()
    expect(wrapper.get('ul').attributes('tabindex')).toBeUndefined()
  })
})
