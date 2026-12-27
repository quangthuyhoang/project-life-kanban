// Tracks which column a horizontal snap-scroller shows, and scrolls to a chosen one.
import { ref, watch, type Ref } from 'vue'

export interface CurrentColumn {
  readonly currentIndex: Readonly<Ref<number>>
  scrollToColumn: (index: number) => void
  onScroll: () => void
  /** Call when the user takes over the scroller (pointer, wheel or keys). */
  onUserScroll: () => void
}

/** The scroller must be the offset parent of its columns (`relative`). */
export function useCurrentColumn(scroller: Readonly<Ref<HTMLElement | null>>): CurrentColumn {
  const currentIndex = ref(0)
  // While a tapped column is scrolling into view, the columns passed on the way are ignored.
  let targetLeft: number | null = null

  function columnLefts(element: HTMLElement): number[] {
    return Array.from(element.children, (child) =>
      child instanceof HTMLElement ? child.offsetLeft : 0,
    )
  }

  function scrollToColumn(index: number): void {
    const element = scroller.value
    if (!element) return
    const left = columnLefts(element)[index]
    if (left === undefined) return
    currentIndex.value = index
    if (Math.abs(element.scrollLeft - left) < 1) {
      targetLeft = null
      return
    }
    targetLeft = left
    const isReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    element.scrollTo({ left, behavior: isReducedMotion ? 'auto' : 'smooth' })
  }

  function onScroll(): void {
    const element = scroller.value
    if (!element) return
    if (targetLeft !== null) {
      if (Math.abs(element.scrollLeft - targetLeft) < 1) targetLeft = null
      return
    }
    const distances = columnLefts(element).map((left) => Math.abs(left - element.scrollLeft))
    currentIndex.value = Math.max(0, distances.indexOf(Math.min(...distances)))
  }

  function onUserScroll(): void {
    targetLeft = null
  }

  // A new scroller (another board) starts at the first column.
  watch(scroller, () => {
    currentIndex.value = 0
    targetLeft = null
  })

  return { currentIndex, scrollToColumn, onScroll, onUserScroll }
}
