// Groups requests for the same work: at most one run in flight and one queued, never started closer
// together than a minimum gap, so a burst of events costs one or two reloads.

/** The least time between the starts of two runs. */
export const MIN_GAP_MS = 500

/** How long the first request of a burst waits for the rest. */
export const GATHER_MS = 50

export interface Coalesced {
  request: () => void
  /** Drops what is queued; a run in flight is left to finish. */
  cancel: () => void
}

export function coalesce(run: () => Promise<unknown>): Coalesced {
  let timer: ReturnType<typeof setTimeout> | undefined
  let isRunning = false
  let isQueued = false
  let lastStart = -Infinity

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
    const done = (): void => {
      isRunning = false
      if (isQueued) schedule()
    }
    run().then(done, done)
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
    },
  }
}
