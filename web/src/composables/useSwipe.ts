// A sideways swipe on a list row: a long one, or a quick flick. Anything more up and down than
// sideways is scrolling and wins, also halfway through, and starts at the screen's edges are left to
// the phone's "back" gesture. Put `touch-action: pan-y` on the element, or the browser takes
// sideways movements for itself.
import { onScopeDispose, ref, type Ref } from 'vue'

export type SwipeDirection = 'left' | 'right'

/** How far a finger must travel for a slow swipe to count. */
export const SWIPE_THRESHOLD_PX = 72
/** A flick counts from here on, if the finger is still moving this fast (px/ms) when it lifts. */
export const FLICK_PX = 28
export const FLICK_SPEED = 0.3
/** The last stretch of the movement that the speed is taken from. */
const SPEED_WINDOW_MS = 100
export const SWIPE_EDGE_PX = 30
const INTENT_PX = 10
const SCROLL_PX = 10
/** A swipe under way may wander this far up or down before that can end it. */
const WANDER_PX = 24

interface Options {
  readonly canSwipe: (direction: SwipeDirection) => boolean
  readonly onSwipe: (direction: SwipeDirection) => void
}

interface Gesture {
  readonly pointerId: number
  readonly x: number
  readonly y: number
  isSwiping: boolean
  /** Where the finger was lately, oldest first. */
  trail: readonly { readonly x: number; readonly at: number }[]
}

/** Sideways speed over the end of the movement, in px/ms; negative to the left. */
function speedAt({ trail }: Gesture, x: number, at: number): number {
  const from = trail.find((point) => at - point.at <= SPEED_WINDOW_MS)
  return from && at > from.at ? (x - from.x) / (at - from.at) : 0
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
      trail: [{ x: event.clientX, at: event.timeStamp }],
    }
    window.addEventListener('scroll', cancel, true)
  }

  function onPointerMove(event: PointerEvent): void {
    if (!gesture || event.pointerId !== gesture.pointerId) return
    const dx = event.clientX - gesture.x
    const across = Math.abs(dx)
    const down = Math.abs(event.clientY - gesture.y)
    const at = event.timeStamp
    gesture.trail = [
      ...gesture.trail.filter((point) => at - point.at <= SPEED_WINDOW_MS),
      { x: event.clientX, at },
    ]
    if (!gesture.isSwiping) {
      // The browser has not taken the movement for scrolling, or it would have cancelled it: thumbs
      // move in an arc, so mostly sideways is enough.
      if (across >= INTENT_PX && across > down) {
        gesture.isSwiping = true
        isClickSuppressed = true
        if (event.currentTarget instanceof Element) {
          event.currentTarget.setPointerCapture?.(event.pointerId)
        }
      } else {
        if (down >= SCROLL_PX && down >= across) cancel()
        return
      }
    } else if (down > across && down > WANDER_PX) {
      cancel()
      return
    }
    offset.value = canSwipe(directionOf(dx)) ? dx : 0
  }

  function onPointerUp(event: PointerEvent): void {
    if (!gesture || event.pointerId !== gesture.pointerId) return
    const dx = offset.value
    const speed = speedAt(gesture, event.clientX, event.timeStamp)
    const isFar = Math.abs(dx) >= SWIPE_THRESHOLD_PX
    // Still going the way it went: flicked back towards the start is a change of mind.
    const isFlick = Math.abs(dx) >= FLICK_PX && speed * Math.sign(dx) >= FLICK_SPEED
    const isBack = isFar && speed * Math.sign(dx) <= -FLICK_SPEED
    const isMeant = gesture.isSwiping && (isFlick || (isFar && !isBack))
    reset()
    if (isMeant && canSwipe(directionOf(dx))) onSwipe(directionOf(dx))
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
