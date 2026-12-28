// Today store: the caller's Today list from today_candidates(), in the order the database returns
// it, with writes still on their way laid on top; plus the week's progress and Undo. A failed write
// goes to stores/failures.ts, which the app shows on every screen.
import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { apiErrorCode, describeWriteError } from '@/api/client'
import { canMoveCard } from '@/lib/permissions'
import { supabase } from '@/lib/supabase'
import { LIST_TIMEOUT_MS, within } from '@/lib/timeout'
import { putInSlot, type Slot } from '@/lib/boardDrop'
import { endPosition } from '@/lib/positions'
import { isDone, markDone, placeAfter, remove, reorder, unpin } from '@/lib/todayList'
import type { Rows } from '@/lib/todayList'
import { planRanks } from '@/lib/todayOrder'
import { useAuthStore } from '@/stores/auth'
import { useBoardStore } from '@/stores/board'
import { useFailuresStore, type NewFailure } from '@/stores/failures'
import {
  createSender,
  createSilence,
  dayFor,
  isUnanswered,
  NotSentError,
  readList,
  sendDone,
  sendPin,
  sendRanks,
  sendTomorrow,
  sendUnpin,
  type Day,
  type Sent,
  type Snapshot,
  type Undo,
} from '@/stores/todayWrites'
import { createWriteQueue } from '@/stores/writeQueue'
import type { MemberRole, ProjectProgress, TodayCandidate } from '@/api/types'

export type TodayState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly error: string }
  | { readonly status: 'ready'; readonly data: Rows }

/** The message after "done" or "tomorrow", with Undo when it can be taken back. */
export interface TodayNotice {
  readonly key: number
  readonly message: string
  readonly canUndo: boolean
}

/** What a pin or unpin needs to name the card if it fails. */
export interface PinnedCard {
  readonly projectId: string
  readonly title: string
}

export type TodayResult =
  | { readonly status: 'saved' }
  | { readonly status: 'failed'; readonly message: string }
  | { readonly status: 'abandoned' }

/** A change shown over the list until a load that started after it was answered. */
interface Change {
  readonly key: number
  readonly apply: (rows: Rows) => Rows
  /** Set once answered; null while on its way. */
  readonly settled: number | null
  /** Kept across loads: where a card stays after being checked off. */
  readonly isHeld?: boolean
  /** A pin: the server picks its rank, so the list here doesn't have it until it is read again. */
  readonly isRankUnknown?: boolean
}

/** The one card a reorder moved, and the two it was put between. */
export interface Move {
  readonly cardId: string
  readonly slot: Slot
}

interface Shown {
  readonly key: number
  readonly cardIds: readonly string[]
}

// The server runs one person's Today writes one at a time anyway, and their order matters.
const QUEUE = 'today'

/** The ranks of the pinned rows. */
const ranksOf = (rows: Rows): number[] => rows.flatMap((row) => row.rank ?? [])

/** Why a write failed, as a sentence for the user. */
function reasonFor(error: unknown): string {
  if (!(error instanceof NotSentError)) return describeWriteError(error)
  return 'The server is not answering, so this was not sent.'
}

export const useTodayStore = defineStore('today', () => {
  const auth = useAuthStore()
  const failures = useFailuresStore()
  const state = ref<TodayState>({ status: 'loading' })
  const loadedAt = ref<Date | null>(null)
  const changes = shallowRef<readonly Change[]>([])
  const notice = shallowRef<TodayNotice | null>(null)
  const progress = shallowRef<readonly ProjectProgress[] | null>(null)
  const roles = shallowRef<ReadonlyMap<string, MemberRole>>(new Map())

  const queue = createWriteQueue<Shown>(() => auth.user?.id)
  // The card versions the API last returned to us.
  const versions = new Map<string, number>()
  let undoNotice: (() => void) | null = null
  let sequence = 0
  const silence = createSilence()
  // Moves on when the server may not have the ranks that later writes were planned on.
  let rankPlan = 0

  // Requests are numbered so a slow, older response can't replace what a newer one delivered.
  let latestRequest = 0
  let shownRequest = 0

  /** The list to show. */
  const items = computed<Rows>(() => {
    if (state.value.status !== 'ready') return []
    return changes.value.reduce((rows, change) => change.apply(rows), state.value.data)
  })

  const savingIds = computed<ReadonlySet<string>>(
    () => new Set(queue.slow.value.flatMap((write) => write.cardIds)),
  )

  /**
   * Fetches or refreshes. Never goes back to loading, so a refresh is silent. False means it failed
   * and is worth trying again.
   */
  async function load(): Promise<boolean> {
    const request = ++latestRequest
    const since = sequence
    try {
      // No p_day: the database decides what "today" is in the profile's timezone.
      // As a GET (the function is stable), so postgrest-js retries a dropped request.
      const { data, error } = await within(
        LIST_TIMEOUT_MS,
        supabase.rpc('today_candidates', undefined, { get: true }),
      )
      if (error) throw error
      if (request < shownRequest) return true
      shownRequest = request
      // What was answered before this request started is in what it returned.
      changes.value = changes.value.filter(
        (change) => change.isHeld || change.settled === null || change.settled > since,
      )
      loadedAt.value = new Date()
      state.value = { status: 'ready', data }
      return true
    } catch {
      // Keep a list already on screen; an outdated failure says nothing about newer requests.
      if (request !== latestRequest) return true
      if (state.value.status !== 'ready') {
        state.value = { status: 'error', error: 'Could not load your Today list.' }
      }
      return false
    }
  }

  /** Loads again after an error, showing the loading state since the user asked for it. */
  async function retry(): Promise<void> {
    if (state.value.status === 'error') state.value = { status: 'loading' }
    await load()
  }

  /** The week's numbers per project. A failure keeps what is there; with nothing, it is absent. */
  async function loadProgress(): Promise<void> {
    try {
      const { data, error } = await within(
        LIST_TIMEOUT_MS,
        supabase.rpc('week_progress', undefined, { get: true }),
      )
      if (!error) progress.value = data
    } catch {
      // The strip is extra: the list matters, and says when the connection is down.
    }
  }

  /** The caller's role per project, to offer only what the server will accept. */
  async function loadRoles(): Promise<void> {
    const userId = auth.user?.id
    if (userId === undefined) return
    try {
      const { data, error } = await within(
        LIST_TIMEOUT_MS,
        supabase.from('project_members').select('project_id, role').eq('user_id', userId),
      )
      if (!error) roles.value = new Map(data.map((row) => [row.project_id, row.role]))
    } catch {
      // Without roles every action is offered and the server decides.
    }
  }

  /** Whether "done" is worth offering; unknown roles leave it to the server. */
  function canFinish(row: TodayCandidate): boolean {
    const role = roles.value.get(row.project_id)
    return role === undefined || canMoveCard(role, row.column_category, 'done')
  }

  function addChange(
    key: number,
    apply: Change['apply'],
    options: Pick<Change, 'isHeld' | 'isRankUnknown'> = {},
  ): void {
    changes.value = [...changes.value, { ...options, key, apply, settled: null }]
  }

  function reviseChange(key: number, apply: Change['apply']): void {
    changes.value = changes.value.map((change) =>
      change.key === key && !change.isHeld ? { ...change, apply } : change,
    )
  }

  /** What ranks planned now rest on; null when they can't be relied on even now. */
  function planBasis(): number | null {
    return changes.value.some((change) => change.isRankUnknown) ? null : rankPlan
  }

  function dropChanges(key: number): void {
    changes.value = changes.value.filter((change) => change.key !== key)
  }

  /**
   * Shows a change at once and sends it in turn. On failure only that change is taken back; either
   * way the list is read again once nothing else is waiting.
   */
  async function write(
    key: number,
    cardIds: readonly string[],
    send: (sender: ReturnType<typeof createSender>, day: Day) => Promise<Sent>,
    onSaved: (sent: Sent) => void,
    onFailed: (error: unknown) => NewFailure,
    /** True when the caller is on screen to say the failure itself. */
    isSaidHere: () => boolean = () => false,
    /** False for a write that turns out to have nothing to send. */
    hasRequest: () => boolean = () => true,
  ): Promise<TodayResult> {
    const sender = createSender(auth.user?.id)
    const startedAt = new Date()
    const result = await queue.run<TodayResult>(
      QUEUE,
      { key, cardIds },
      async () => {
        if (hasRequest()) await silence.check(key)
        const day = await dayFor(startedAt)
        const sent = await send(sender, day)
        for (const cardId of cardIds) {
          if (sent.version !== null) versions.set(cardId, sent.version)
        }
        const settled = ++sequence
        changes.value = changes.value.map((change) =>
          change.key === key ? { ...change, settled } : change,
        )
        onSaved(sent)
        return { status: 'saved' }
      },
      (error) => {
        if (isUnanswered(error)) silence.begin(sequence)
        rankPlan += 1
        dropChanges(key)
        const failure = onFailed(error)
        // Reported while the write still counts as pending, so leaving is questioned throughout.
        if (!isSaidHere()) failures.report(failure)
        return Promise.resolve({ status: 'failed', message: failure.message })
      },
    )
    if (result.status !== 'abandoned' && queue.pending.value.length === 0) {
      load().catch(() => undefined)
      loadProgress().catch(() => undefined)
    }
    return result
  }

  /**
   * The version to send: the newest known to hold nothing the user hasn't seen, which is the one on
   * the list or one made by their own saves since. Asked once any save from the sheet is answered.
   */
  function versionFor(row: TodayCandidate): () => number {
    const board = useBoardStore()
    return () =>
      Math.max(row.version, versions.get(row.card_id) ?? 0, board.savedVersion(row.card_id))
  }

  function above(cardId: string): readonly string[] {
    const ids = items.value.map((row) => row.card_id)
    return ids.slice(0, ids.indexOf(cardId))
  }

  /** Runs "done" or "tomorrow" and offers to take it back. */
  async function act(
    row: TodayCandidate,
    options: {
      readonly apply: Change['apply']
      readonly hold: Change['apply'] | null
      readonly canUndo: boolean
      readonly message: string
      readonly failure: string
      /** The action as named when it can't be undone: "marking “X” done". */
      readonly undoing: string
      readonly send: (
        sender: ReturnType<typeof createSender>,
        day: Day,
        version: (before: Snapshot | null) => number,
        /** Replaces what is shown for this write. */
        revise: (apply: Change['apply']) => void,
      ) => Promise<Sent>
    },
  ): Promise<void> {
    const key = ++sequence
    const places = above(row.card_id)
    const version = versionFor(row)
    const board = useBoardStore()
    let undo: Undo | null = null
    let isSaved = false
    let isUndone = false
    const lost = (message: string): NewFailure => ({
      kind: 'card',
      projectId: row.project_id,
      cardId: row.card_id,
      message,
    })

    addChange(key, options.apply)
    if (options.hold) addChange(key, options.hold, { isHeld: true })
    // The newest action replaces the message: one Undo at a time.
    notice.value = { key, message: options.message, canUndo: options.canUndo }
    undoNotice = () => {
      isUndone = true
      // The place held for a done card stays until the undo is in: it may be refused.
      changes.value = changes.value.filter((change) => change.key !== key || change.isHeld)
      const undoKey = ++sequence
      addChange(undoKey, (rows) => placeAfter(rows, row, places))
      // Queued after the action, so `undo` is set by the time this is sent.
      write(
        undoKey,
        [row.card_id],
        async () => {
          if (undo) return { version: await undo.run(), undo: null }
          // The action was made, but there is nothing to put back: the user must not think it was.
          if (isSaved) throw new Error('nothing to undo with')
          // The action itself failed, and has said so.
          dropChanges(undoKey)
          return { version: null, undo: null }
        },
        () => dropChanges(key),
        (error) => {
          if (apiErrorCode(error) === 'version_conflict') {
            return lost(`“${row.title}” was changed somewhere else, so it was not undone.`)
          }
          const isExplained = undo || error instanceof NotSentError
          const reason = isExplained ? reasonFor(error) : 'Open the card to check it.'
          return lost(`Could not undo ${options.undoing}. ${reason}`)
        },
        undefined,
        // An action that failed leaves nothing to undo.
        () => undo !== null || isSaved,
      ).catch(() => undefined)
    }

    await write(
      key,
      [row.card_id],
      async (sender, day) => {
        await board.settled(row.card_id)
        return options.send(sender, day, version, (apply) => reviseChange(key, apply))
      },
      (sent) => {
        undo = sent.undo
        isSaved = true
        // Nothing to take back after all (the card was already done, or could not be read first).
        if (!undo && !isUndone && notice.value?.key === key) {
          notice.value = { ...notice.value, canUndo: false }
        }
      },
      (error) => {
        if (notice.value?.key === key) notice.value = null
        return lost(`“${row.title}” ${options.failure}. ${reasonFor(error)}`)
      },
    )
  }

  function find(cardId: string): TodayCandidate | undefined {
    return items.value.find((row) => row.card_id === cardId)
  }

  /** Completes a card: it stays in its place, struck through. */
  async function finish(cardId: string): Promise<void> {
    const row = find(cardId)
    if (!row || isDone(row) || !canFinish(row)) return
    const role = roles.value.get(row.project_id)
    const canUndo = role !== undefined && canMoveCard(role, 'done', row.column_category)
    const doneAt = new Date().toISOString()
    const places = above(cardId)
    // "Done" pins an unpinned card. It is sent the rank shown here, so that a reorder made before
    // the answer is planned on what the server will have.
    const rank = row.rank === null ? endPosition(ranksOf(items.value)) : null
    const basis = planBasis()
    const shownAt =
      (at: number | null): Change['apply'] =>
      (rows) =>
        markDone(rows, cardId, doneAt, at)
    await act(row, {
      apply: shownAt(rank),
      // A newly pinned card gets the last rank, which would move it on the next load.
      hold: (rows) => {
        const now = rows.find((other) => other.card_id === cardId)
        return now ? placeAfter(rows, now, places) : rows
      },
      canUndo,
      message: canUndo
        ? `“${row.title}” marked done.`
        : `“${row.title}” marked done. Your role can’t move it back.`,
      failure: 'was not marked done',
      undoing: `marking “${row.title}” done`,
      send: async (sender, day, version, revise) => {
        let at = rank
        if (at !== null && basis !== rankPlan) {
          // Without a fresh list, the server picks.
          const fresh = await readList().catch(() => null)
          const isUnpinned = fresh?.find((other) => other.card_id === cardId)?.rank === null
          at = fresh && isUnpinned ? endPosition(ranksOf(fresh)) : null
          rankPlan += 1
          revise(shownAt(at))
        }
        return sendDone(sender, cardId, day, version, canUndo, at)
      },
    })
  }

  /** Moves a card to tomorrow: it leaves the list. */
  async function postpone(cardId: string): Promise<void> {
    const row = find(cardId)
    if (!row || isDone(row)) return
    await act(row, {
      apply: (rows) => remove(rows, cardId),
      hold: null,
      canUndo: true,
      message: `“${row.title}” moved to tomorrow.`,
      failure: 'was not moved to tomorrow',
      undoing: `moving “${row.title}” to tomorrow`,
      send: (sender, day, version) => sendTomorrow(sender, cardId, day, version),
    })
  }

  function undo(): void {
    if (!notice.value?.canUndo) return
    notice.value = null
    undoNotice?.()
  }

  function pinWrite(
    isPinned: boolean,
    cardId: string,
    { projectId, title }: PinnedCard,
    isSaidHere: (() => boolean) | undefined,
  ): Promise<TodayResult> {
    const key = ++sequence
    const asked = { kind: 'pin', projectId, cardId, title, isPinned } as const
    const failed = isPinned ? 'was not pinned to Today' : 'was not unpinned from Today'
    addChange(key, isPinned ? (rows) => rows : (rows) => unpin(rows, cardId), {
      isRankUnknown: isPinned,
    })
    return write(
      key,
      [cardId],
      (sender, day) => (isPinned ? sendPin : sendUnpin)(sender, cardId, day),
      // An earlier failure of this card must not be retried over this.
      () => failures.resolve(asked),
      (error) => ({ ...asked, message: `“${title}” ${failed}. ${reasonFor(error)}` }),
      isSaidHere,
    )
  }

  /** Pins a card to today; it shows up with the next load. */
  function pin(cardId: string, card: PinnedCard, isSaidHere?: () => boolean): Promise<TodayResult> {
    return pinWrite(true, cardId, card, isSaidHere)
  }

  function removePin(
    cardId: string,
    card: PinnedCard,
    isSaidHere?: () => boolean,
  ): Promise<TodayResult> {
    return pinWrite(false, cardId, card, isSaidHere)
  }

  /**
   * Saves a new order of the whole list. With `move`, an order that has to be planned again places
   * only that card in the server's list, so that what changed there meanwhile stays.
   */
  async function arrange(order: readonly string[], move?: Move): Promise<void> {
    let writes = planRanks(items.value, order)
    const basis = planBasis()
    const key = ++sequence
    // Only a failure that was on screen when this order was made is answered by saving it.
    const earlier = failures.list.find((failure) => failure.kind === 'order')
    const shownAs: Change['apply'] = (rows) => reorder(rows, order, writes)
    // The new order replaces the places held for done cards.
    changes.value = changes.value.filter((change) => !change.isHeld)
    addChange(key, shownAs)
    await write(
      key,
      writes.map((entry) => entry.cardId),
      async (sender, day) => {
        if (basis !== rankPlan) {
          // A write this was planned on did not happen: plan again from what the server has.
          const fresh = await readList()
          const ids = fresh.map((row) => row.card_id)
          if (move && !ids.includes(move.cardId)) throw new Error('card left the list')
          const next = move ? putInSlot(ids, move.cardId, move.slot) : order
          writes = planRanks(fresh, next)
          rankPlan += 1
          reviseChange(key, (rows) => reorder(rows, next, writes))
        }
        return sendRanks(sender, writes, day)
      },
      () => {
        if (earlier && failures.list.includes(earlier)) failures.dismiss(earlier.key)
      },
      (error) => ({
        kind: 'order',
        message: `The new order of Today was not saved. ${reasonFor(error)}`,
      }),
    )
  }

  function dismissNotice(): void {
    notice.value = null
  }

  return {
    state,
    loadedAt,
    items,
    savingIds,
    notice,
    progress,
    isWriting: computed(() => queue.pending.value.length > 0),
    load,
    retry,
    loadProgress,
    loadRoles,
    canFinish,
    finish,
    postpone,
    undo,
    pin,
    unpin: removePin,
    arrange,
    dismissNotice,
  }
})
