// Groups requests for the same work: at most one run in flight and one queued, never started closer
// together than a minimum gap, so a burst of events costs one or two reloads.
import { within } from '@/lib/timeout'

/** The least time between the starts of two runs. */
export const MIN_GAP_MS = 500

/** How long the first request of a burst waits for the rest. */
export const GATHER_MS = 50

/**
 * A run still out after this long no longer holds back the next one. Longer than any read's own
 * limit: this is for work that has none.
 */
export const RUN_LIMIT_MS = 60_000

export interface Coalesced {
  request: () => void
  /** Drops what is queued, and no longer waits for a run in flight, which is left to finish. */
  cancel: () => void
}

export function coalesce(run: () => Promise<unknown>): Coalesced {
  let timer: ReturnType<typeof setTimeout> | undefined
  let isRunning = false
  let isQueued = false
  let lastStart = -Infinity
  // Raised by `cancel`, after which the end of an earlier run means nothing here.
  let generation = 0

  function schedule(): void {
    if (timer !== undefined) return
    const wait = Math.max(GATHER_MS, lastStart + MIN_GAP_MS - performance.now())
    timer = setTimeout(start, wait)
  }

  function start(): void {
    timer = undefined
    isRunning = true
    isQueued = false
    lastStart = performance.now()
    const mine = generation
    const done = (): void => {
      if (mine !== generation) return
      isRunning = false
      if (isQueued) schedule()
    }
    within(RUN_LIMIT_MS, run()).then(done, done)
  }

  return {
    request(): void {
      if (isRunning) isQueued = true
      else schedule()
    },
    cancel(): void {
      clearTimeout(timer)
      timer = undefined
      isQueued = false
      isRunning = false
      generation += 1
    },
  }
}
