// Tests for BottomSheet: opening, every way of closing, focus, label and scroll lock.
// jsdom has no showModal()/close(), so they are stubbed here. The stub cannot show that focus stays
// trapped, that the page behind is inert, or that Esc fires `cancel`: that is the browser's job.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils'
import BottomSheet from '@/components/BottomSheet.vue'

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute('open')) return
    this.removeAttribute('open')
    // Browsers fire `close` later, not during the call.
    setTimeout(() => this.dispatchEvent(new Event('close')))
  }
})
afterAll(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
})

enableAutoUnmount(afterEach)
afterEach(() => {
  document.body.innerHTML = ''
})

const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve))

function addButton(): HTMLButtonElement {
  const button = document.createElement('button')
  document.body.append(button)
  return button
}

function addOpener(): HTMLButtonElement {
  const opener = addButton()
  opener.focus()
  return opener
}

// Two sheets where the first hands over to the second, in either template order.
function mountPair(isSecondFirst: boolean) {
  const first = `<BottomSheet v-model:open="a" title="Card">
    <button id="move" @click="a = false; b = true">Move to</button>
  </BottomSheet>`
  const second = '<BottomSheet v-model:open="b" title="Move">Columns</BottomSheet>'
  const Pair = defineComponent({
    components: { BottomSheet },
    setup: () => ({ a: ref(false), b: ref(false) }),
    template: `<button id="card" @click="a = true">Card</button>
      ${isSecondFirst ? second + first : first + second}`,
  })
  return mount(Pair, { attachTo: document.body })
}

function mountSheet(open: boolean, slots: Record<string, string> = {}) {
  const wrapper: VueWrapper = mount(BottomSheet, {
    attachTo: document.body,
    props: {
      open,
      title: 'Move card',
      'onUpdate:open': (value: boolean) => wrapper.setProps({ open: value }),
    },
    slots: { default: '<p>Body text</p>', ...slots },
  })
  return wrapper
}

const isShown = (wrapper: VueWrapper): boolean => wrapper.get('dialog').element.hasAttribute('open')
const closeButton = (wrapper: VueWrapper) => wrapper.get('button[aria-label="Close"]')
const scrollLock = (): string => document.documentElement.style.overflow

async function expectClosedByUser(wrapper: VueWrapper, opener: HTMLElement): Promise<void> {
  await nextTask()
  expect(wrapper.emitted('update:open')).toEqual([[false]])
  expect(isShown(wrapper)).toBe(false)
  expect(document.activeElement).toBe(opener)
  expect(scrollLock()).toBe('')
}

describe('BottomSheet', () => {
  it('stays closed and renders no content until opened', () => {
    const wrapper = mountSheet(false)
    expect(isShown(wrapper)).toBe(false)
    expect(wrapper.text()).toBe('')
    expect(scrollLock()).toBe('')
  })

  it('opens on first render, moves focus in and locks page scroll', () => {
    addOpener()
    const wrapper = mountSheet(true)
    expect(isShown(wrapper)).toBe(true)
    expect(document.activeElement).toBe(closeButton(wrapper).element)
    expect(scrollLock()).toBe('hidden')
  })

  it('opens when the parent sets open', async () => {
    const wrapper = mountSheet(false)
    await wrapper.setProps({ open: true })
    expect(isShown(wrapper)).toBe(true)
    expect(document.activeElement).toBe(closeButton(wrapper).element)
  })

  it('is labelled by its title', () => {
    const wrapper = mountSheet(true)
    const id = wrapper.get('dialog').attributes('aria-labelledby')
    expect(wrapper.get(`[id="${id}"]`).text()).toBe('Move card')
  })

  it('shows the default slot, and a footer only when one is given', () => {
    expect(mountSheet(true).find('footer').exists()).toBe(false)
    const wrapper = mountSheet(true, { footer: '<button>Save</button>' })
    expect(wrapper.text()).toContain('Body text')
    expect(wrapper.get('footer').text()).toBe('Save')
  })

  it('closes from the close button and returns focus to the opener', async () => {
    const opener = addOpener()
    const wrapper = mountSheet(false)
    await wrapper.setProps({ open: true })
    await closeButton(wrapper).trigger('click')
    await expectClosedByUser(wrapper, opener)
  })

  it('closes on Esc (the cancel event)', async () => {
    const opener = addOpener()
    const wrapper = mountSheet(true)
    wrapper.get('dialog').element.dispatchEvent(new Event('cancel', { cancelable: true }))
    await expectClosedByUser(wrapper, opener)
  })

  it('keeps v-model in sync when the browser closes the dialog itself', async () => {
    const opener = addOpener()
    const wrapper = mountSheet(true)
    ;(wrapper.get('dialog').element as HTMLDialogElement).close()
    await nextTask()
    await expectClosedByUser(wrapper, opener)
  })

  it('closes on a backdrop click', async () => {
    const opener = addOpener()
    const wrapper = mountSheet(true)
    const dialog = wrapper.get('dialog')
    await dialog.trigger('pointerdown')
    await dialog.trigger('pointerup')
    await dialog.trigger('click')
    await expectClosedByUser(wrapper, opener)
  })

  it('ignores clicks inside the sheet', async () => {
    const wrapper = mountSheet(true)
    const body = wrapper.get('p')
    await body.trigger('pointerdown')
    await body.trigger('pointerup')
    await body.trigger('click')
    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  it.each([
    ['starts inside and ends on the backdrop', 'p', 'dialog'],
    ['starts on the backdrop and ends inside', 'dialog', 'p'],
  ])('ignores a press that %s', async (_name, from, to) => {
    const wrapper = mountSheet(true)
    await wrapper.get(from).trigger('pointerdown')
    await wrapper.get(to).trigger('pointerup')
    // The browser dispatches such a click on the common ancestor: the dialog.
    await wrapper.get('dialog').trigger('click')
    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  it('ignores cancel and close events bubbling up from its content', async () => {
    const wrapper = mountSheet(true, { default: '<input type="file" />' })
    const input = wrapper.get('input')
    await input.trigger('cancel')
    input.element.dispatchEvent(new Event('close', { bubbles: true }))
    expect(wrapper.emitted('update:open')).toBeUndefined()
    expect(isShown(wrapper)).toBe(true)
  })

  it('closes and returns focus when the parent sets open to false', async () => {
    const opener = addOpener()
    const wrapper = mountSheet(true)
    await wrapper.setProps({ open: false })
    await nextTask()
    expect(isShown(wrapper)).toBe(false)
    expect(document.activeElement).toBe(opener)
    expect(scrollLock()).toBe('')
    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  it('stays open when reopened before the late close event arrives', async () => {
    const wrapper = mountSheet(true)
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    await nextTask()
    expect(isShown(wrapper)).toBe(true)
    expect(scrollLock()).toBe('hidden')
    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  it('releases the scroll lock and restores focus when unmounted while open', () => {
    const opener = addOpener()
    const wrapper = mountSheet(true)
    wrapper.unmount()
    expect(scrollLock()).toBe('')
    expect(document.activeElement).toBe(opener)
  })

  it('stays open when beforeClose refuses, however the user tries', async () => {
    const wrapper = mountSheet(true)
    await wrapper.setProps({ beforeClose: () => false })
    const dialog = wrapper.get('dialog')
    await closeButton(wrapper).trigger('click')
    dialog.element.dispatchEvent(new Event('cancel', { cancelable: true }))
    await dialog.trigger('pointerdown')
    await dialog.trigger('pointerup')
    await dialog.trigger('click')
    expect(wrapper.emitted('update:open')).toBeUndefined()
    // A second Esc can close the dialog natively without `cancel`: it has to come back.
    ;(dialog.element as HTMLDialogElement).close()
    await nextTask()
    expect(isShown(wrapper)).toBe(true)
    expect(scrollLock()).toBe('hidden')
    expect(wrapper.emitted('update:open')).toBeUndefined()
  })

  it('leaves a cancel that cannot be prevented to the close event that follows', async () => {
    const wrapper = mountSheet(true)
    const dialog = wrapper.get('dialog').element as HTMLDialogElement
    dialog.dispatchEvent(new Event('cancel'))
    expect(wrapper.emitted('update:open')).toBeUndefined()
    dialog.close()
    await nextTask()
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })

  it('does not ask beforeClose when the parent closes it', async () => {
    const beforeClose = vi.fn(() => false)
    const wrapper = mountSheet(true)
    await wrapper.setProps({ beforeClose })
    await wrapper.setProps({ open: false })
    await nextTask()
    expect(beforeClose).not.toHaveBeenCalled()
    expect(isShown(wrapper)).toBe(false)
  })

  it('keeps the page locked while another sheet takes over', async () => {
    const first = mountSheet(true)
    const second = mountSheet(false)
    await second.setProps({ open: true })
    await first.setProps({ open: false })
    expect(scrollLock()).toBe('hidden')
    await second.setProps({ open: false })
    expect(scrollLock()).toBe('')
  })

  // A scripted click doesn't focus the button, which is what a tap does in Safari.
  it('returns focus to an opener that was clicked but never focused', async () => {
    const opener = addButton()
    opener.innerHTML = '<span>Card</span>'
    const wrapper = mountSheet(false)
    opener.querySelector('span')?.click()
    expect(document.activeElement).toBe(document.body)
    await wrapper.setProps({ open: true })
    await closeButton(wrapper).trigger('click')
    await expectClosedByUser(wrapper, opener)
  })

  it('returns focus to the clicked opener even while another control still has focus', async () => {
    const previous = addOpener()
    const opener = addButton()
    const wrapper = mountSheet(false)
    opener.click()
    expect(document.activeElement).toBe(previous)
    await wrapper.setProps({ open: true })
    await closeButton(wrapper).trigger('click')
    await expectClosedByUser(wrapper, opener)
  })

  it.each([
    ['the click was not recent', 1000, false],
    ['something else was clicked since', 0, true],
  ])('does not move focus to an old click when %s', async (_name, wait, isClickedAway) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const opener = addButton()
    const wrapper = mountSheet(false)
    opener.click()
    vi.advanceTimersByTime(wait)
    if (isClickedAway) document.body.click()
    vi.useRealTimers()
    await wrapper.setProps({ open: true })
    await wrapper.setProps({ open: false })
    expect(document.activeElement).not.toBe(opener)
  })

  it.each([
    ['before', true],
    ['after', false],
  ])(
    'hands focus back to the first opener when the second sheet comes %s the first',
    async (_order, isSecondFirst) => {
      const wrapper = mountPair(isSecondFirst)
      const card = wrapper.get<HTMLButtonElement>('#card')
      card.element.click()
      await wrapper.vm.$nextTick()
      const move = wrapper.get<HTMLButtonElement>('#move')
      await move.trigger('click')
      await nextTask()
      expect(scrollLock()).toBe('hidden')
      const open = wrapper.findAll('dialog').filter((dialog) => dialog.element.open)
      expect(open).toHaveLength(1)
      expect(open[0]?.element.contains(document.activeElement)).toBe(true)
      await open[0]?.get('button[aria-label="Close"]').trigger('click')
      await nextTask()
      expect(document.activeElement).toBe(card.element)
      expect(scrollLock()).toBe('')
    },
  )
})
