// Drag behavior for SortableJS lists, as the Today list has it inline: share this with it.

export const DRAG_OPTIONS = {
  // Pointer and touch events rather than the browser's own drag and drop, which iOS lacks.
  forceFallback: true,
  // Nothing slides into place, so there is nothing to turn off for reduced motion.
  animation: 0,
  // A finger rests first, so that scrolling and swiping stay as they were; a mouse drags at once.
  delayOnTouchOnly: true,
  touchStartThreshold: 6,
  ghostClass: 'opacity-30',
} as const
