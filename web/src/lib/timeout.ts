// A deadline for a promise that may never settle, such as a read over a dead connection, and the
// limits for reads from Supabase, which by itself would be waited on for ever.

/** A read of one row, or one that a write waits on, that takes longer than this has failed. */
export const READ_TIMEOUT_MS = 10_000

/**
 * The same for the lists a screen loads, per page. Longer, as the API's writes get: a slow
 * connection that needs 12 s for a list must still get it, not fail every time.
 */
export const LIST_TIMEOUT_MS = 20_000

/** Rejects if `work` has not settled in `ms`. The work itself is not cancelled. */
export function within<T>(ms: number, work: PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out')), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}
