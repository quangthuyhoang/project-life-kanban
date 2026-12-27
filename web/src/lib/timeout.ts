// A deadline for a promise that may never settle, such as a read over a dead connection.

/** Rejects if `work` has not settled in `ms`. The work itself is not cancelled. */
export function within<T>(ms: number, work: PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out')), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}
