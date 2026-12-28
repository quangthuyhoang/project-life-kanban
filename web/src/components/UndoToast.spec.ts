// Tests for the Undo message: what is announced, and when it goes away.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils'
import UndoToast, { UNDO_MS } from '@/components/UndoToast.vue'

enableAutoUnmount(afterEach)
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const notice = { key: 1, message: '“Boxes” marked done.', canUndo: true }

function toast(props: Partial<{ pausedReason: string | null }> = {}): VueWrapper {
  return mount(UndoToast, {
    attachTo: document.body,
    props: { notice, pausedReason: null, ...props },
  })
}

const isDismissed = (view: VueWrapper): boolean => view.emitted('dismiss') !== undefined
const box = (view: VueWrapper) => view.get('[role="status"]').element.parentElement

function pointer(view: VueWrapper, type: string, pointerType: string): void {
  box(view)?.dispatchEvent(new PointerEvent(type, { pointerType }))
}

describe('UndoToast', () => {
  it('announces politely into a region that is there beforehand', async () => {
    const view = mount(UndoToast, { props: { notice: null, pausedReason: null } })
    const region = view.get('[role="status"]').element
    expect(view.find('button').exists()).toBe(false)
    await view.setProps({ notice })
    expect(view.get('[role="status"]').element).toBe(region)
    expect(region.textContent).toBe(notice.message)
  })

  it('goes after a few seconds', () => {
    const view = toast()
    vi.advanceTimersByTime(UNDO_MS - 1)
    expect(isDismissed(view)).toBe(false)
    vi.advanceTimersByTime(1)
    expect(isDismissed(view)).toBe(true)
  })

  it('stays while its button has the focus, and leaves after', async () => {
    const view = toast()
    view.get<HTMLButtonElement>('button').element.focus()
    await view.vm.$nextTick()
    vi.advanceTimersByTime(UNDO_MS * 3)
    expect(isDismissed(view)).toBe(false)
    view.get<HTMLButtonElement>('button').element.blur()
    await view.vm.$nextTick()
    vi.advanceTimersByTime(UNDO_MS)
    expect(isDismissed(view)).toBe(true)
  })

  it('stays under a mouse, but a tap does not pin it there', async () => {
    const view = toast()
    pointer(view, 'pointerenter', 'mouse')
    await view.vm.$nextTick()
    vi.advanceTimersByTime(UNDO_MS * 3)
    expect(isDismissed(view)).toBe(false)
    pointer(view, 'pointerleave', 'mouse')
    pointer(view, 'pointerenter', 'touch')
    await view.vm.$nextTick()
    vi.advanceTimersByTime(UNDO_MS)
    expect(isDismissed(view)).toBe(true)
  })

  it('starts over for a newer message', async () => {
    const view = toast()
    vi.advanceTimersByTime(UNDO_MS - 1000)
    await view.setProps({ notice: { ...notice, key: 2 } })
    vi.advanceTimersByTime(UNDO_MS - 1)
    expect(isDismissed(view)).toBe(false)
  })

  it('offers no button without an Undo, and a disabled one while paused', async () => {
    const view = toast({ pausedReason: 'the server is unreachable' })
    expect(view.get('button').attributes('disabled')).toBeDefined()
    await view.setProps({ notice: { ...notice, canUndo: false } })
    expect(view.find('button').exists()).toBe(false)
  })
})
