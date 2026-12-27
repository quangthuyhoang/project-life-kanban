// The board store's write queue: what is shown while a write is on its way, the order writes go
// out in, which version each one is sent on, and what happens when one fails. Screens don't use
// this directly: they call the board store's actions.
import { computed, shallowRef, type ComputedRef, type ShallowRef } from 'vue'
import { ApiError, apiErrorCode, describeWriteError, UserChangedError } from '@/api/client'
import type { Card } from '@/api/types'
import type { BoardCard } from '@/stores/board'

/** A save that takes longer than this is pointed out. */
export const SLOW_SAVE_MS = 1_000

export type WriteResult =
  | { readonly status: 'saved'; readonly card: Card }
  | {
      readonly status: 'failed'
      readonly message: string
      /** The server's error code, when it answered with one. */
      readonly code: string | null
      /**
       * Set when the card was read again because what we had may be out of date (conflict, 403,
       * 404, or no answer at all): the card as it is now, or null when it is gone. Undefined if it
       * wasn't read.
       */
      readonly current?: Card | null
    }
  /** The user signed out or switched; say and undo nothing. The write may have happened. */
  | { readonly status: 'abandoned' }

/** A write that is shown but not yet answered. */
export interface PendingWrite {
  readonly key: number
  readonly cardId: string
  readonly patch: Partial<BoardCard>
  /** The stand-in shown for a card being created. */
  readonly created: BoardCard | null
}

interface Dependencies {
  readonly userId: () => string | undefined
  /** Takes a card the server answered with into the board. */
  readonly accept: (card: Card) => void
  /** Reads a card again after a failure; must settle. */
  readonly fetchCard: (cardId: string) => Promise<Card | null>
  /** Reads the board again, for a role or archived state that may have changed. */
  readonly reloadBoard: () => void
}

interface Edit {
  readonly cardId: string
  /** The version the change is based on. */
  readonly version: number
  /**
   * True when a form supplied the version. A form may only be saved on a version whose content it
   * has seen, so it follows only the writes made since it last read the card.
   */
  readonly isFromForm: boolean
  readonly patch: Partial<BoardCard>
  readonly send: (version: number) => Promise<Card>
  /** Whether the answer is surely our change on top of the version sent, and nobody else's. */
  readonly isOurs: (card: Card, sent: number) => boolean
}

export interface CardWrites {
  readonly pending: ShallowRef<readonly PendingWrite[]>
  /** Cards whose save has taken longer than a moment. */
  readonly savingIds: ComputedRef<ReadonlySet<string>>
  /** The next number in the order of writes, reads and answers. */
  tick: () => number
  /** The number last given out. */
  now: () => number
  /** A form is about to read this card: it will have seen only what is answered by then. */
  markRead: (cardId: string) => void
  create: (queue: string, created: BoardCard, send: () => Promise<Card>) => Promise<WriteResult>
  edit: (edit: Edit) => Promise<WriteResult>
  hasPending: (cardId: string) => boolean
  /** Resolves when the writes to this card made so far have been answered or given up on. */
  settled: (cardId: string) => Promise<void>
}

export function createCardWrites(deps: Dependencies): CardWrites {
  const pending = shallowRef<readonly PendingWrite[]>([])
  const slow = shallowRef<ReadonlySet<number>>(new Set())
  // Per card: the version each of our own writes started from, the one it produced, and when the
  // write was made.
  const ownVersions = new Map<string, Map<number, { to: number; key: number }>>()
  const readAt = new Map<string, number>()
  // One write at a time per card (and per column for new cards), in the order they were made.
  const queues = new Map<string, Promise<unknown>>()
  let sequence = 0

  const tick = (): number => ++sequence

  function enqueue<T>(queue: string, task: () => Promise<T>): Promise<T> {
    const result = (queues.get(queue) ?? Promise.resolve()).then(task)
    queues.set(
      queue,
      result.catch(() => undefined),
    )
    return result
  }

  function drop(key: number): void {
    pending.value = pending.value.filter((write) => write.key !== key)
  }

  /** The version to send: `version`, advanced past our own writes made after `since`. */
  function latestOwn(cardId: string, version: number, since: number): number {
    const links = ownVersions.get(cardId)
    let latest = version
    for (let link = links?.get(latest); link && link.key > since; link = links?.get(latest)) {
      latest = link.to
    }
    return latest
  }

  function linkVersions(cardId: string, from: number, to: number, key: number): void {
    const links = ownVersions.get(cardId) ?? new Map<number, { to: number; key: number }>()
    ownVersions.set(cardId, links)
    if (to > from) links.set(from, { to, key })
  }

  async function failure(error: unknown, cardId: string): Promise<WriteResult> {
    const code = apiErrorCode(error)
    const failed = { status: 'failed', message: describeWriteError(error), code } as const
    // The role, or whether the project is archived, may be what changed.
    if (code === 'forbidden' || code === 'project_archived') deps.reloadBoard()
    const isStale = code === 'version_conflict' || code === 'forbidden' || code === 'not_found'
    // No answer: the write may or may not have landed, and only reading tells.
    const isUnanswered = error instanceof ApiError && error.status === 0
    if (!isStale && !isUnanswered) return failed
    try {
      return { ...failed, current: await deps.fetchCard(cardId) }
    } catch {
      return failed
    }
  }

  /**
   * Shows the change at once, sends it in turn, then takes the server's card. On failure only this
   * write's change is removed: whatever else landed meanwhile stays.
   */
  function run(
    queue: string,
    shown: PendingWrite,
    send: () => Promise<Card>,
    onFailure: (error: unknown) => Promise<WriteResult>,
  ): Promise<WriteResult> {
    const userId = deps.userId()
    pending.value = [...pending.value, shown]
    const timer = setTimeout(() => (slow.value = new Set([...slow.value, shown.key])), SLOW_SAVE_MS)
    return enqueue(queue, async (): Promise<WriteResult> => {
      // Queued behind another write, the user may have changed: don't send it as somebody else.
      if (deps.userId() !== userId) return { status: 'abandoned' }
      try {
        const card = await send()
        deps.accept(card)
        drop(shown.key)
        return { status: 'saved', card }
      } catch (error) {
        if (error instanceof UserChangedError) return { status: 'abandoned' }
        // Read before removing the change, so the card does not flicker if it did land.
        const result = await onFailure(error)
        drop(shown.key)
        return result
      }
    }).finally(() => clearTimeout(timer))
  }

  return {
    pending,
    savingIds: computed(
      () =>
        new Set(
          pending.value.filter((write) => slow.value.has(write.key)).map((write) => write.cardId),
        ),
    ),
    tick,
    now: () => sequence,
    markRead(cardId): void {
      readAt.set(cardId, tick())
    },
    create(queue, created, send): Promise<WriteResult> {
      const shown = { key: tick(), cardId: created.id, patch: {}, created }
      return run(queue, shown, send, async (error) => {
        const result = await failure(error, created.id)
        // The id is ours, so finding the card means the create landed and only the answer was lost.
        return result.status === 'failed' && result.current
          ? { status: 'saved', card: result.current }
          : result
      })
    },
    edit({ cardId, version, isFromForm, patch, send, isOurs }): Promise<WriteResult> {
      const key = tick()
      const since = isFromForm ? (readAt.get(cardId) ?? 0) : 0
      return run(
        cardId,
        { key, cardId, patch, created: null },
        async () => {
          const sent = latestOwn(cardId, version, since)
          const saved = await send(sent)
          if (isOurs(saved, sent)) linkVersions(cardId, sent, saved.version, key)
          return saved
        },
        (error) => failure(error, cardId),
      )
    },
    hasPending: (cardId) => pending.value.some((write) => write.cardId === cardId),
    async settled(cardId): Promise<void> {
      await queues.get(cardId)
    },
  }
}
