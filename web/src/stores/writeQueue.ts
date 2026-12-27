// What every optimistic write does, to cards and to project settings alike: shows its change until
// the answer is in, sends writes to one thing in the order they were made, points out a slow one and
// never sends a queued one as somebody else.
import { computed, shallowRef, type ComputedRef, type ShallowRef } from 'vue'
import { UserChangedError } from '@/api/client'

/** A save that takes longer than this is pointed out. */
export const SLOW_SAVE_MS = 1_000

/** The user signed out or switched; say and undo nothing. The write may have happened. */
export interface Abandoned {
  readonly status: 'abandoned'
}

export interface WriteQueue<Shown extends { readonly key: number }> {
  /** The writes not yet answered, in the order they were made. */
  readonly pending: ShallowRef<readonly Shown[]>
  /** Those whose save has taken longer than a moment. */
  readonly slow: ComputedRef<readonly Shown[]>
  /**
   * Shows `shown` at once and sends when the queue's earlier writes are done. `onFailure` runs
   * while the change is still shown, so that reading what the server has causes no flicker.
   */
  run: <Result>(
    queue: string,
    shown: Shown,
    send: () => Promise<Result>,
    onFailure: (error: unknown) => Promise<Result>,
  ) => Promise<Result | Abandoned>
  /** Resolves when the queue's writes made so far have been answered or given up on. */
  settled: (queue: string) => Promise<void>
}

export function createWriteQueue<Shown extends { readonly key: number }>(
  userId: () => string | undefined,
): WriteQueue<Shown> {
  const pending = shallowRef<readonly Shown[]>([])
  const slowKeys = shallowRef<ReadonlySet<number>>(new Set())
  const queues = new Map<string, Promise<unknown>>()

  return {
    pending,
    slow: computed(() => pending.value.filter((write) => slowKeys.value.has(write.key))),
    run<Result>(
      queue: string,
      shown: Shown,
      send: () => Promise<Result>,
      onFailure: (error: unknown) => Promise<Result>,
    ): Promise<Result | Abandoned> {
      const startedBy = userId()
      const drop = (): void => {
        pending.value = pending.value.filter((write) => write.key !== shown.key)
      }
      pending.value = [...pending.value, shown]
      const timer = setTimeout(
        () => (slowKeys.value = new Set([...slowKeys.value, shown.key])),
        SLOW_SAVE_MS,
      )
      const task = async (): Promise<Result | Abandoned> => {
        // Queued behind another write, the user may have changed.
        if (userId() !== startedBy) return { status: 'abandoned' }
        try {
          const result = await send()
          drop()
          return result
        } catch (error) {
          if (error instanceof UserChangedError) return { status: 'abandoned' }
          const result = await onFailure(error)
          drop()
          return result
        }
      }
      const result = (queues.get(queue) ?? Promise.resolve())
        .then(task)
        .finally(() => clearTimeout(timer))
      queues.set(
        queue,
        result.catch(() => undefined),
      )
      return result
    },
    async settled(queue): Promise<void> {
      await queues.get(queue)
    },
  }
}
