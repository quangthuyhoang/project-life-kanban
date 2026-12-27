// Whether an element's content is taller than the element, so it has something to scroll.
import { onUpdated, ref, watch, type Ref } from 'vue'

/** Re-checks when the element is resized and when the calling component re-renders. */
export function useIsOverflowing(
  target: Readonly<Ref<HTMLElement | null>>,
): Readonly<Ref<boolean>> {
  const isOverflowing = ref(false)

  function measure(): void {
    const element = target.value
    isOverflowing.value = element !== null && element.scrollHeight > element.clientHeight
  }

  watch(
    target,
    (element, _previous, onCleanup) => {
      measure()
      // Missing in jsdom.
      if (!element || typeof ResizeObserver === 'undefined') return
      const observer = new ResizeObserver(measure)
      observer.observe(element)
      onCleanup(() => observer.disconnect())
    },
    { flush: 'post' },
  )
  onUpdated(measure)

  return isOverflowing
}
