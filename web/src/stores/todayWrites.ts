// What each Today action sends and how it is undone, for the today store. Nothing is held here.
// A request with no answer may still have landed, so the rows are read before it counts as failed.
import {
  ApiError,
  apiErrorCode,
  getHealth,
  finishToday,
  getMe,
  moveToTomorrow,
  pinToday,
  unpinToday,
  updateCard,
  UserChangedError,
} from '@/api/client'
import { browserTimeZone, dayKey, isValidTimeZone } from '@/lib/dates'
import { supabase } from '@/lib/supabase'
import { within } from '@/lib/timeout'
import { useAuthStore } from '@/stores/auth'
import { READ_TIMEOUT_MS } from '@/stores/board'
import { useMeStore } from '@/stores/me'
import type { Card, Tables } from '@/api/types'
import type { Rows } from '@/lib/todayList'
import type { RankWrite } from '@/lib/todayOrder'

export type CardBefore = Pick<
  Tables<'cards'>,
  'column_id' | 'position' | 'due_at' | 'completed_at' | 'version'
>
export type Pin = Pick<Tables<'today_items'>, 'day' | 'rank' | 'done_at'>

/** The card and the caller's pins of it, as they were before a write. */
export interface Snapshot {
  readonly card: CardBefore
  readonly pins: readonly Pin[]
}

export interface Day {
  /** D as `YYYY-MM-DD`, in the profile's timezone. */
  readonly day: string
  readonly next: string
  readonly timeZone: string
}

/** How to put things back, for an action that can be undone. */
export interface Undo {
  /** The card's version after the action, as the API returned it. */
  readonly version: number
  readonly run: () => Promise<number>
}

export interface Sent {
  /** The card's version as last returned, or null when the action doesn't say. */
  readonly version: number | null
  readonly undo: Undo | null
}

/** A queued write that was never sent, because the server had stopped answering. */
export class NotSentError extends Error {
  constructor() {
    super('The server is not answering')
    this.name = 'NotSentError'
  }
}

export function isUnanswered(error: unknown): boolean {
  return error instanceof ApiError && error.status === 0
}

/**
 * For writes that waited behind one that got no answer: they share one quick look at the server, so
 * that each doesn't wait out its own time limit. A server that answers it, however slowly it does
 * the writes, is sent them all.
 */
export function createSilence() {
  let upTo = 0
  let answers: Promise<boolean> | null = null

  return {
    /** A write got no answer; `latest` is the key of the newest write made by then. */
    begin(latest: number): void {
      upTo = latest
      answers = null
    },
    async check(key: number): Promise<void> {
      if (key > upTo) return
      answers ??= getHealth().then((status) => status !== 'offline')
      if (!(await answers)) throw new NotSentError()
    },
  }
}

/** The list as the server has it now. */
export async function readList(): Promise<Rows> {
  const { data, error } = await within(
    READ_TIMEOUT_MS,
    supabase.rpc('today_candidates', undefined, { get: true }),
  )
  if (error) throw error
  return data
}

export function dayAfter(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString().slice(0, 10)
}

/**
 * apiFetch sends as whoever is signed in when it is called, so every request here is preceded by
 * this: reads in between take long enough for somebody else to have signed in.
 */
export function createSender(startedBy: string | undefined) {
  const auth = useAuthStore()

  function check(): void {
    if (auth.user?.id !== startedBy) throw new UserChangedError()
  }

  /** Sends; on no answer, `landed` reads what the server has: null means it did not happen. */
  async function send<T>(request: () => Promise<T>, landed: () => Promise<T | null>): Promise<T> {
    check()
    try {
      return await request()
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 0) throw error
      const found = await landed().catch(() => null)
      if (found === null) throw error
      return found
    }
  }

  return { check, send }
}

type Sender = ReturnType<typeof createSender>

/** The profile's timezone, asked for if it isn't here yet: it decides which day is written. */
export async function dayFor(instant: Date): Promise<Day> {
  const me = useMeStore()
  const profile = me.state.status === 'ready' ? me.state.data : await getMe()
  const zone = profile.timezone
  const timeZone = isValidTimeZone(zone) ? zone : browserTimeZone()
  const day = dayKey(instant, timeZone) ?? ''
  return { day, next: dayAfter(day), timeZone }
}

async function readPins(cardId: string, upTo: string): Promise<readonly Pin[]> {
  const { data, error } = await within(
    READ_TIMEOUT_MS,
    supabase
      .from('today_items')
      .select('day, rank, done_at')
      .eq('card_id', cardId)
      .lte('day', upTo),
  )
  if (error) throw error
  return data
}

async function readSnapshot(cardId: string, upTo: string): Promise<Snapshot> {
  const [card, pins] = await Promise.all([
    within(
      READ_TIMEOUT_MS,
      supabase
        .from('cards')
        .select('column_id, position, due_at, completed_at, version')
        .eq('id', cardId)
        .maybeSingle(),
    ),
    readPins(cardId, upTo),
  ])
  if (card.error) throw card.error
  if (!card.data) throw new Error('card not found')
  return { card: card.data, pins }
}

const pinOn = (pins: readonly Pin[], day: string): Pin | undefined =>
  pins.find((pin) => pin.day === day)

/** Unfinished pins of days before `day`: what unpin and tomorrow remove besides their own. */
const leftOver = (pins: readonly Pin[], day: string): readonly Pin[] =>
  pins.filter((pin) => pin.day < day && pin.done_at === null)

async function unpin(sender: Sender, cardId: string, day: string): Promise<true> {
  return sender.send(
    async () => {
      await unpinToday(day, cardId)
      return true as const
    },
    async () => {
      const pins = await readPins(cardId, day)
      return pinOn(pins, day) || leftOver(pins, day).length > 0 ? null : true
    },
  )
}

async function pin(
  sender: Sender,
  cardId: string,
  day: string,
  rank: number | null,
): Promise<void> {
  await sender.send(
    async () => {
      await pinToday({ card_id: cardId, day, ...(rank !== null && { rank }) })
      return true
    },
    async () => {
      const found = pinOn(await readPins(cardId, day), day)
      return found && (rank === null || found.rank === rank) ? true : null
    },
  )
}

/**
 * PATCHes the card back. A card that already reads as wanted counts as saved, both when there was
 * no answer and when the version is refused: a browser sends a request again by itself after a
 * dropped answer, and the first one may have landed.
 */
async function patchBack(
  sender: Sender,
  cardId: string,
  changes: Parameters<typeof updateCard>[1],
  isBack: (card: CardBefore) => boolean,
): Promise<number> {
  const readBack = async (): Promise<Pick<Card, 'version'> | null> => {
    const { card } = await readSnapshot(cardId, '0001-01-01')
    // Never past our own change: what came after it is somebody's we haven't seen.
    return isBack(card) ? { version: Math.min(card.version, changes.version + 1) } : null
  }
  try {
    const saved = await sender.send<Pick<Card, 'version'>>(
      () => updateCard(cardId, changes),
      readBack,
    )
    return saved.version
  } catch (error) {
    if (apiErrorCode(error) !== 'version_conflict') throw error
    const found = await readBack().catch(() => null)
    if (!found) throw error
    return found.version
  }
}

export async function sendDone(
  sender: Sender,
  cardId: string,
  { day }: Day,
  version: (before: Snapshot | null) => number,
  canUndo: boolean,
  rank: number | null,
): Promise<Sent> {
  // Without the snapshot the action still goes out; it just can't be undone.
  const before = await readSnapshot(cardId, day).catch(() => null)
  const sent = version(before)
  const card = await sender.send<Pick<Card, 'version'>>(
    async () => (await finishToday(day, cardId, sent, rank)).card,
    async () => {
      const after = await readSnapshot(cardId, day)
      return pinOn(after.pins, day)?.done_at ? after.card : null
    },
  )
  // A card somebody else had completed comes back unchanged: there is nothing of ours to reopen.
  const isOurs = before?.card.completed_at === null && card.version === sent + 1
  if (!canUndo || !before || !isOurs) return { version: card.version, undo: null }

  const run = async (): Promise<number> => {
    const { column_id, position } = before.card
    const changes = { column_id, position, version: card.version }
    const restored = await patchBack(
      sender,
      cardId,
      changes,
      (now) => now.completed_at === null && now.column_id === column_id,
    )
    if (!pinOn(before.pins, day)) {
      // Removing the pin that "done" made also removes earlier unfinished ones: put those back.
      await unpin(sender, cardId, day)
      for (const old of leftOver(before.pins, day)) await pin(sender, cardId, old.day, old.rank)
    }
    return restored
  }
  return { version: card.version, undo: { version: card.version, run } }
}

export async function sendTomorrow(
  sender: Sender,
  cardId: string,
  { day, next, timeZone }: Day,
  version: (before: Snapshot | null) => number,
): Promise<Sent> {
  const before = await readSnapshot(cardId, next).catch(() => null)
  const sent = version(before)
  const card = await sender.send<Pick<Card, 'version' | 'due_at'>>(
    async () => (await moveToTomorrow(day, cardId, sent)).card,
    async () => {
      const after = await readSnapshot(cardId, next)
      const isMoved =
        pinOn(after.pins, next) !== undefined &&
        pinOn(after.pins, day) === undefined &&
        leftOver(after.pins, day).length === 0
      return isMoved ? after.card : null
    },
  )
  if (!before) return { version: card.version, undo: null }

  // The server moves a due date to the next day, and only one that falls on or before this one.
  // Anything else that differs is somebody's edit, and is left alone.
  const oldDue = before.card.due_at
  const movedDue =
    oldDue !== null &&
    card.due_at !== null &&
    (dayKey(oldDue, timeZone) ?? '') <= day &&
    dayKey(card.due_at, timeZone) === next &&
    card.version === sent + 1

  const run = async (): Promise<number> => {
    let restored = card.version
    // The card first: if somebody changed it meanwhile, nothing at all is touched.
    if (movedDue) {
      const due = Date.parse(oldDue)
      restored = await patchBack(
        sender,
        cardId,
        { due_at: oldDue, version: card.version },
        (now) => now.due_at !== null && Date.parse(now.due_at) === due,
      )
    }
    // Before the old pins go back: removing a day's pin removes earlier unfinished ones too.
    if (!pinOn(before.pins, next)) await unpin(sender, cardId, next)
    const removed = [...leftOver(before.pins, day), ...before.pins.filter((old) => old.day === day)]
    for (const old of removed) await pin(sender, cardId, old.day, old.rank)
    return restored
  }
  return { version: card.version, undo: { version: card.version, run } }
}

export async function sendPin(sender: Sender, cardId: string, { day }: Day): Promise<Sent> {
  await pin(sender, cardId, day, null)
  return { version: null, undo: null }
}

export async function sendUnpin(sender: Sender, cardId: string, { day }: Day): Promise<Sent> {
  await unpin(sender, cardId, day)
  return { version: null, undo: null }
}

export async function sendRanks(
  sender: Sender,
  writes: readonly RankWrite[],
  { day }: Day,
): Promise<Sent> {
  for (const { cardId, rank } of writes) await pin(sender, cardId, day, rank)
  return { version: null, undo: null }
}
