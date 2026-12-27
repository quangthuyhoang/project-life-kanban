// Comments store: a card's comments read from Supabase under RLS, what is being typed about them,
// and their writes (shown at once, sent in turn through api/client.ts). Typed text stays in the box
// while the card is open; a write that fails after that goes to stores/failures.ts.
import { computed, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import {
  ApiError,
  apiErrorCode,
  createComment,
  describeWriteError,
  updateComment,
} from '@/api/client'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { supabase } from '@/lib/supabase'
import { within } from '@/lib/timeout'
import { newUuid } from '@/lib/uuid'
import { useAuthStore } from '@/stores/auth'
import { READ_TIMEOUT_MS, useBoardStore } from '@/stores/board'
import { useFailuresStore, type CommentFailure } from '@/stores/failures'
import { createWriteQueue } from '@/stores/writeQueue'
import type { Comment, Tables } from '@/api/types'

export const COMMENT_MAX_LENGTH = 4000

const COLUMNS =
  'id, card_id, author_type, author_id, kind, body, created_at, updated_at, ' +
  'profiles!comments_author_id_fkey(display_name)'

export type CommentRow = Pick<
  Tables<'comments'>,
  'id' | 'card_id' | 'author_type' | 'author_id' | 'kind' | 'body' | 'created_at' | 'updated_at'
> & { readonly profiles: { readonly display_name: string } | null }

export type ShownComment = CommentRow & { readonly isSending: boolean }

export type Thread =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'ready'; readonly data: readonly CommentRow[] }

/** An editor open on one of the user's notes. */
export interface Edit {
  readonly text: string
  /** The text it started from. */
  readonly base: string
  readonly error: string | null
}

/** What is typed about one card and not yet sent. */
export interface Box {
  readonly text: string
  readonly error: string | null
  /** A failed post: the same text again goes out under the same id, so it is never made twice. */
  readonly retry: { readonly id: string; readonly body: string } | null
  /** The failed posts at the head of `text`, so that a later one goes after them. */
  readonly failed: string
  readonly edits: ReadonlyMap<string, Edit>
}

/** The card a write is about, as a failure names it. */
export interface CardRef {
  readonly projectId: string
  readonly cardId: string
  readonly title: string
}

interface Write {
  readonly key: number
  readonly commentId: string
  readonly body: string
  /** The text an edit replaces; null for a new comment. */
  readonly base: string | null
  readonly card: CardRef
}

type Result =
  | { readonly status: 'saved' }
  | { readonly status: 'failed'; readonly message: string; readonly code: string | null }
  | { readonly status: 'abandoned' }

const EMPTY_BOX: Box = { text: '', error: null, retry: null, failed: '', edits: new Map() }

const REASONS: Readonly<Record<string, string>> = {
  project_archived: 'The project is archived. Nothing was saved.',
  forbidden: 'You are not allowed to do that.',
  not_found: 'The card or comment is gone, or you no longer have access to it.',
  id_unavailable: 'Try posting it again.',
}

/** As the server counts it: characters, not UTF-16 units, without surrounding space. */
export function commentLength(text: string): number {
  return [...text.trim()].length
}

/** Whether the server would take this text. */
export function isSendable(text: string): boolean {
  const length = commentLength(text)
  return length > 0 && length <= COMMENT_MAX_LENGTH
}

/** Both texts, so that neither is dropped. */
function joined(first: string, second: string): string {
  if (second.trim() === '' || second.trim() === first.trim()) return first
  return `${first}\n\n${second}`
}

function byCreation(a: CommentRow, b: CommentRow): number {
  const difference = Date.parse(a.created_at) - Date.parse(b.created_at)
  if (difference !== 0) return difference
  return a.id < b.id ? -1 : 1
}

export const useCommentsStore = defineStore('comments', () => {
  const auth = useAuthStore()
  const queue = createWriteQueue<Write>(() => auth.user?.id)
  const threads = shallowRef<ReadonlyMap<string, Thread>>(new Map())
  const boxes = shallowRef<ReadonlyMap<string, Box>>(new Map())
  // Server answers, kept so that a read which started before one cannot undo it.
  const answered = shallowRef<ReadonlyMap<string, { seq: number; row: CommentRow }>>(new Map())
  const saved = shallowRef(0)
  const held = new Map<string, number>()
  const requests = new Map<string, number>()
  let sequence = 0

  function thread(cardId: string): Thread {
    return threads.value.get(cardId) ?? { status: 'loading' }
  }

  function setThread(cardId: string, next: Thread): void {
    threads.value = new Map([...threads.value, [cardId, next]])
  }

  function box(cardId: string): Box {
    return boxes.value.get(cardId) ?? EMPTY_BOX
  }

  function setBox(cardId: string, changes: Partial<Box>): void {
    boxes.value = new Map([...boxes.value, [cardId, { ...box(cardId), ...changes }]])
  }

  function setEditor(cardId: string, commentId: string, edit: Edit | null): void {
    const edits = new Map(box(cardId).edits)
    if (edit) edits.set(commentId, edit)
    else edits.delete(commentId)
    setBox(cardId, { edits })
  }

  function newest(a: CommentRow | undefined, b: CommentRow): CommentRow {
    return a && Date.parse(a.updated_at) > Date.parse(b.updated_at) ? a : b
  }

  /** The server's comments for a card: the loaded ones and those answered since. */
  function confirmed(cardId: string): CommentRow[] {
    const current = thread(cardId)
    const rows = new Map(
      (current.status === 'ready' ? current.data : []).map((row) => [row.id, row]),
    )
    for (const { row } of answered.value.values()) {
      if (row.card_id === cardId) rows.set(row.id, newest(rows.get(row.id), row))
    }
    return [...rows.values()].sort(byCreation)
  }

  /** What to show: the server's comments with writes still on their way on top. */
  function comments(cardId: string): readonly ShownComment[] {
    const rows = new Map<string, ShownComment>(
      confirmed(cardId).map((row) => [row.id, { ...row, isSending: false }]),
    )
    for (const write of queue.pending.value) {
      if (write.card.cardId !== cardId) continue
      const row = rows.get(write.commentId)
      if (write.base !== null) {
        if (row) rows.set(row.id, { ...row, body: write.body, isSending: true })
      } else if (!row) {
        const now = new Date().toISOString()
        rows.set(write.commentId, {
          id: write.commentId,
          card_id: cardId,
          author_type: 'user',
          author_id: auth.user?.id ?? null,
          kind: 'note',
          body: write.body,
          created_at: now,
          updated_at: now,
          profiles: null,
          isSending: true,
        })
      }
    }
    return [...rows.values()]
  }

  /** A post that turns out to have arrived takes its text out of the box. */
  function forgetArrived(row: CommentRow): void {
    const current = box(row.card_id)
    if (current.retry?.id !== row.id) return
    const isStillThere = current.text.trim() === row.body
    setBox(row.card_id, {
      retry: null,
      error: null,
      text: isStillThere ? '' : current.text,
    })
  }

  function accept(comment: Comment | CommentRow): void {
    const { id, card_id, author_type, author_id, kind, body, created_at, updated_at } = comment
    const known = confirmed(card_id).find((row) => row.id === id)
    const profiles = 'profiles' in comment ? comment.profiles : (known?.profiles ?? null)
    const row: CommentRow = {
      ...{ id, card_id, author_type, author_id, kind, body, created_at, updated_at },
      profiles,
    }
    sequence += 1
    answered.value = new Map([...answered.value, [id, { seq: sequence, row }]])
    forgetArrived(row)
  }

  async function readRows(cardId: string): Promise<CommentRow[]> {
    return within(
      READ_TIMEOUT_MS,
      fetchAllRows((from, to) =>
        supabase
          .from('comments')
          .select(COLUMNS, { count: 'exact' })
          .eq('card_id', cardId)
          .order('created_at')
          .order('id')
          .range(from, to)
          .overrideTypes<CommentRow[], { merge: false }>(),
      ),
    )
  }

  /** One comment as the server has it now, or null. Throws if it can't be read. */
  async function readOne(commentId: string): Promise<CommentRow | null> {
    const { data, error } = await within(
      READ_TIMEOUT_MS,
      supabase
        .from('comments')
        .select(COLUMNS)
        .eq('id', commentId)
        .maybeSingle()
        .overrideTypes<CommentRow, { merge: false }>(),
    )
    if (error) throw error
    return data
  }

  /** Loads or refreshes a card's comments. False means it failed and is worth trying again. */
  async function load(cardId: string): Promise<boolean> {
    const request = (requests.get(cardId) ?? 0) + 1
    requests.set(cardId, request)
    const since = sequence
    try {
      const rows = await readRows(cardId)
      if (requests.get(cardId) !== request) return true
      // What was answered before this read started is in what it returned.
      answered.value = new Map(
        [...answered.value].filter(([, { seq, row }]) => row.card_id !== cardId || seq > since),
      )
      setThread(cardId, { status: 'ready', data: rows })
      for (const row of rows) forgetArrived(row)
      return true
    } catch {
      if (requests.get(cardId) !== request) return true
      // What was loaded stays on screen.
      if (thread(cardId).status !== 'ready') setThread(cardId, { status: 'error' })
      return false
    }
  }

  /** Whether a sheet is showing this card's comments. */
  function isShown(cardId: string): boolean {
    return (held.get(cardId) ?? 0) > 0
  }

  /** Reads again the comments of every card shown, for changes made elsewhere. */
  async function refreshShown(): Promise<void> {
    await Promise.all([...held.keys()].filter(isShown).map(load))
  }

  async function retry(cardId: string): Promise<void> {
    if (thread(cardId).status === 'error') setThread(cardId, { status: 'loading' })
    await load(cardId)
  }

  /** Puts a failed write's text back where it was typed. */
  function putBack(failure: CommentFailure & { readonly message: string }): void {
    const { cardId, commentId, body, base, message } = failure
    if (base === null) {
      const { text, failed } = box(cardId)
      // Failed posts go back in the order they were made, ahead of anything typed since.
      const isAfterAnother = failed !== '' && text.startsWith(failed)
      const lostSoFar = isAfterAnother ? joined(failed, body) : body
      setBox(cardId, {
        text: joined(lostSoFar, text.slice(isAfterAnother ? failed.length : 0).trim()),
        failed: lostSoFar,
        error: message,
        retry: { id: commentId, body },
      })
      return
    }
    const open = box(cardId).edits.get(commentId)
    // An editor opened since holds newer text, made from what failed.
    const isNewer = open !== undefined && open.text !== open.base
    setEditor(cardId, commentId, { text: isNewer ? open.text : body, base, error: message })
  }

  function isDirty(cardId: string): boolean {
    const { text, edits } = box(cardId)
    if (text.trim() !== '') return true
    return [...edits.values()].some((edit) => edit.text.trim() !== edit.base.trim())
  }

  function discard(cardId: string): void {
    boxes.value = new Map([...boxes.value].filter(([id]) => id !== cardId))
  }

  /**
   * Call while a sheet shows this card: failures are then said in its box. Returns what to call
   * when it no longer does.
   */
  function hold(cardId: string): () => void {
    held.set(cardId, (held.get(cardId) ?? 0) + 1)
    for (const failure of useFailuresStore().takeComments(cardId)) putBack(failure)
    return () => {
      held.set(cardId, (held.get(cardId) ?? 1) - 1)
      // Typed text is kept until discarded; an untouched editor or an old message is not.
      if (held.get(cardId) === 0 && !isDirty(cardId)) discard(cardId)
    }
  }

  /** Says a failure in the box, or in the app shell once the box has gone. */
  function lost(write: Write, reason: string, code: string | null): void {
    const { commentId, body, base, card } = write
    const what = base === null ? 'was not posted' : 'was not saved'
    const failure = {
      kind: 'comment',
      projectId: card.projectId,
      cardId: card.cardId,
      title: card.title,
      // An id the server refuses would be refused again.
      commentId: code === 'id_unavailable' ? newUuid() : commentId,
      body,
      base,
      message: `Your comment on “${card.title}” ${what}. ${reason}`,
    } as const
    if (held.get(card.cardId)) putBack(failure)
    else useFailuresStore().report(failure)
  }

  /** Whether the server has the write after all; an unanswered one may or may not have landed. */
  async function hasLanded(write: Write): Promise<boolean> {
    try {
      const row = await readOne(write.commentId)
      if (!row) return false
      accept(row)
      return write.base === null || row.body === write.body
    } catch {
      return false
    }
  }

  async function run(write: Omit<Write, 'key'>, isSaidHere = false): Promise<Result> {
    const shown: Write = { ...write, key: ++sequence }
    const { commentId, body, base, card } = shown
    const done = (): Result => {
      saved.value += 1
      return { status: 'saved' }
    }
    return queue.run<Result>(
      card.cardId,
      shown,
      async () => {
        const comment =
          base === null
            ? await createComment(card.cardId, { id: commentId, body })
            : await updateComment(commentId, { body })
        accept(comment)
        return done()
      },
      async (error) => {
        const isUnanswered = error instanceof ApiError && error.status === 0
        if (isUnanswered && (await hasLanded(shown))) return done()
        const code = apiErrorCode(error)
        // The role, or whether the project is archived, may be what changed.
        if (code === 'forbidden' || code === 'project_archived') {
          useBoardStore()
            .refresh(card.projectId)
            .catch(() => undefined)
        }
        const reason = isUnanswered
          ? 'Could not reach the server, so it may not have been saved.'
          : (REASONS[code ?? ''] ?? describeWriteError(error))
        if (!isSaidHere) lost(shown, reason, code)
        return { status: 'failed', message: reason, code }
      },
    )
  }

  /** Posts what is in the box, which empties at once. */
  async function post(card: CardRef): Promise<void> {
    const current = box(card.cardId)
    if (!isSendable(current.text)) return
    const body = current.text.trim()
    const commentId = current.retry?.body === body ? current.retry.id : newUuid()
    setBox(card.cardId, { text: '', error: null, retry: null, failed: '' })
    await run({ commentId, body, base: null, card })
  }

  function type(cardId: string, text: string): void {
    setBox(cardId, { text })
  }

  function startEdit(cardId: string, comment: Pick<CommentRow, 'id' | 'body'>): void {
    setEditor(cardId, comment.id, { text: comment.body, base: comment.body, error: null })
  }

  function typeEdit(cardId: string, commentId: string, text: string): void {
    const edit = box(cardId).edits.get(commentId)
    if (edit) setEditor(cardId, commentId, { ...edit, text })
  }

  function cancelEdit(cardId: string, commentId: string): void {
    setEditor(cardId, commentId, null)
  }

  async function saveEdit(card: CardRef, commentId: string): Promise<void> {
    const edit = box(card.cardId).edits.get(commentId)
    if (!edit || !isSendable(edit.text)) return
    const body = edit.text.trim()
    setEditor(card.cardId, commentId, null)
    if (body !== edit.base) await run({ commentId, body, base: edit.base, card })
  }

  /** Tries a failed write again, for the failures list: null once it is saved. */
  async function resend(
    failure: CommentFailure,
  ): Promise<{ readonly message: string; readonly commentId: string } | null> {
    const { projectId, cardId, title, commentId, body, base } = failure
    const stays = (reason: string, id = commentId) => ({
      message: `Your comment on “${title}” was not saved. ${reason}`,
      commentId: id,
    })
    if (base !== null) {
      // Comments have no version: only reading tells whether this would replace a later change.
      let row: CommentRow | null
      try {
        row = await readOne(commentId)
      } catch {
        return stays('Could not reach the server.')
      }
      if (!row) return stays(REASONS.not_found ?? '')
      accept(row)
      if (row.body === body) return null
      if (row.body !== base) {
        return stays('It has been changed since. Open the card to compare.')
      }
    }
    const card = { projectId, cardId, title }
    const result = await run({ commentId, body, base, card }, true)
    if (result.status !== 'failed') return null
    return stays(result.message, result.code === 'id_unavailable' ? newUuid() : commentId)
  }

  return {
    thread,
    comments,
    box,
    load,
    retry,
    isShown,
    refreshShown,
    type,
    post,
    startEdit,
    typeEdit,
    cancelEdit,
    saveEdit,
    isDirty,
    discard,
    hold,
    resend,
    /** Counts writes that have been saved, for whoever shows what happened. */
    saved: computed(() => saved.value),
    isWriting: computed(() => queue.pending.value.length > 0),
  }
})
