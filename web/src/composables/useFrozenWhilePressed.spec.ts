import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { useFrozenWhilePressed, type Frozen } from '@/composables/useFrozenWhilePressed'

const live = ref('one')
const scope = effectScope()
let frozen: Frozen<string>

beforeEach(() => {
  vi.useFakeTimers()
  live.value = 'one'
  frozen = scope.run(() => useFrozenWhilePressed(() => live.value))!
  frozen.press()
  live.value = 'two'
})
afterEach(() => {
  frozen.release()
  vi.useRealTimers()
})

function send(type: string, props: Record<string, unknown> = {}): void {
  window.dispatchEvent(Object.assign(new Event(type), props))
}

describe('useFrozenWhilePressed', () => {
  it.each([
    ['mouseup', {}],
    ['touchend', { touches: [] }],
    ['touchcancel', { touches: [] }],
    ['pointercancel', { pointerType: 'mouse' }],
  ])('shows the live value just after %s, not during it', (type, props) => {
    expect(frozen.shown.value).toBe('one')
    send(type, props)
    expect(frozen.shown.value).toBe('one')
    vi.runAllTimers()
    expect(frozen.shown.value).toBe('two')
  })

  it.each([
    ['another finger is still down', 'touchend', { touches: [{}] }],
    ['a browser takes a touch over to scroll', 'pointercancel', { pointerType: 'touch' }],
  ])('stays held while %s', (_, type, props) => {
    send(type, props)
    vi.runAllTimers()
    expect(frozen.shown.value).toBe('one')
  })

  it('keeps the value from the first press, and follows again after a release', () => {
    frozen.press()
    expect(frozen.shown.value).toBe('one')
    frozen.release()
    expect(frozen.shown.value).toBe('two')
  })

  it('is not released by a timer left from the press before', () => {
    send('mouseup')
    frozen.press()
    vi.runAllTimers()
    expect(frozen.shown.value).toBe('one')
  })
})
