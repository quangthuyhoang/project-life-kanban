// A sideways swipe on a list row. Anything that looks like scrolling wins, also halfway through, and
// starts at the screen's edges are left to iOS's "back" gesture. Put `touch-action: pan-y` on the
// element, or the browser takes sideways movements for itself.
import { onScopeDispose, ref, type Ref } from 'vue'

export type SwipeDirection = 'left' | 'right'

/** How far a finger must travel for the swipe to count. */
export const SWIPE_THRESHOLD_PX = 96
export const SWIPE_EDGE_PX = 30
const INTENT_PX = 12
const SCROLL_PX = 10
/** Sideways has to beat up-and-down by this much to start a swipe. */
const SIDEWAYS_RATIO = 1.5

interface Options {
  readonly canSwipe: (direction: SwipeDirection) => boolean
  readonly onSwipe: (direction: SwipeDirection) => void
}

interface Gesture {
  readonly pointerId: number
  readonly x: number
  readonly y: number
  isSwiping: boolean
}

export interface Swipe {
  /** How far the row is dragged; 0 when there is nothing to show. */
  readonly offset: Ref<number>
  readonly onPointerDown: (event: PointerEvent) => void
  readonly onPointerMove: (event: PointerEvent) => void
  readonly onPointerUp: (event: PointerEvent) => void
  /** Swallows the click that a swipe or a long press ends with. */
  readonly onClickCapture: (event: MouseEvent) => void
  /** Gives the gesture up, e.g. because it became a drag or the browser took it for scrolling. */
  readonly cancel: () => void
}

export function useSwipe({ canSwipe, onSwipe }: Options): Swipe {
  const offset = ref(0)
  let gesture: Gesture | null = null
  let isClickSuppressed = false

  function reset(): void {
    gesture = null
    offset.value = 0
    window.removeEventListener('scroll', cancel, true)
  }

  function cancel(): void {
    isClickSuppressed = true
    reset()
  }

  const directionOf = (dx: number): SwipeDirection => (dx > 0 ? 'right' : 'left')

  function onPointerDown(event: PointerEvent): void {
    // A second finger ends whatever the first one was doing.
    if (!event.isPrimary) return reset()
    isClickSuppressed = false
    reset()
    // A mouse has the buttons, and dragging it is for reordering.
    if (event.pointerType === 'mouse') return
    if (event.clientX < SWIPE_EDGE_PX || event.clientX > window.innerWidth - SWIPE_EDGE_PX) return
    gesture = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      isSwiping: false,
    }
    window.addEventListener('scroll', cancel, true)
  }

  function onPointerMove(event: PointerEvent): void {
    if (!gesture || event.pointerId !== gesture.pointerId) return
    const dx = event.clientX - gesture.x
    const across = Math.abs(dx)
    const down = Math.abs(event.clientY - gesture.y)
    if (!gesture.isSwiping) {
      if (across >= INTENT_PX && across > down * SIDEWAYS_RATIO) {
        gesture.isSwiping = true
        isClickSuppressed = true
        if (event.currentTarget instanceof Element) {
          event.currentTarget.setPointerCapture?.(event.pointerId)
        }
      } else {
        if (down >= SCROLL_PX) cancel()
        return
      }
    } else if (down > across) {
      cancel()
      return
    }
    offset.value = canSwipe(directionOf(dx)) ? dx : 0
  }

  function onPointerUp(event: PointerEvent): void {
    if (!gesture || event.pointerId !== gesture.pointerId) return
    const dx = offset.value
    const isFar = gesture.isSwiping && Math.abs(dx) >= SWIPE_THRESHOLD_PX
    reset()
    if (isFar && canSwipe(directionOf(dx))) onSwipe(directionOf(dx))
  }

  function onClickCapture(event: MouseEvent): void {
    // A click from the keyboard has no detail, and is always meant.
    if (!isClickSuppressed || event.detail === 0) return
    isClickSuppressed = false
    event.preventDefault()
    event.stopPropagation()
  }

  onScopeDispose(reset)

  return { offset, onPointerDown, onPointerMove, onPointerUp, onClickCapture, cancel }
}
