// Holds what a list shows still while a finger or mouse button is down on it. SortableJS notes the
// pressed element and its index at `touchstart` and relies on both at `touchend`, whether or not a
// drag started: a list that changes in between leaves it stuck, or out of step with the data.
import { computed, onScopeDispose, shallowRef, type ComputedRef } from 'vue'

export interface Frozen<T> {
  /** What to render: the live value, or the one from when the press began. */
  readonly shown: ComputedRef<T>
  /** Call from the list's `pointerdown` in the capture phase, ahead of SortableJS. */
  press: () => void
  /** For a list that goes away mid-press, whose release will never be heard. */
  release: () => void
}

export function useFrozenWhilePressed<T>(live: () => T): Frozen<T> {
  const held = shallowRef<{ readonly value: T } | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined

  function release(): void {
    held.value = null
  }

  // Just after, so that SortableJS has finished with the list first.
  function releaseSoon(): void {
    clearTimeout(timer)
    timer = setTimeout(release)
  }

  function onTouchGone(event: Event): void {
    const touches: unknown = Reflect.get(event, 'touches')
    // Another finger is still down.
    if (touches instanceof Object && Reflect.get(touches, 'length') !== 0) return
    releaseSoon()
  }

  // A browser that takes a touch over for scrolling cancels the pointer while the finger is still
  // down, so only a mouse's cancel counts.
  function onPointerCancel(event: Event): void {
    if (Reflect.get(event, 'pointerType') === 'mouse') releaseSoon()
  }

  const listeners = [
    ['mouseup', releaseSoon],
    ['touchend', onTouchGone],
    ['touchcancel', onTouchGone],
    ['pointercancel', onPointerCancel],
  ] as const
  for (const [type, listener] of listeners) window.addEventListener(type, listener, true)
  onScopeDispose(() => {
    clearTimeout(timer)
    for (const [type, listener] of listeners) window.removeEventListener(type, listener, true)
  })

  return {
    shown: computed(() => (held.value ? held.value.value : live())),
    press(): void {
      clearTimeout(timer)
      held.value ??= { value: live() }
    },
    release,
  }
}
