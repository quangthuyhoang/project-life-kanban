// Writes that failed with no open sheet or form to say so: what was lost, and what it takes to get
// it back. Kept until dismissed or resolved; views/FailureCentre.vue shows them on every screen.
import { shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { mergeDraft, toDraft, type CardDraft } from '@/lib/cardForm'
import { newUuid } from '@/lib/uuid'
import { useBoardStore } from '@/stores/board'
import { useCommentsStore } from '@/stores/comments'
import { useProjectAdminStore } from '@/stores/projectAdmin'
import { useTodayStore } from '@/stores/today'
import type { Card, ColumnCreate, ProjectCreate } from '@/api/types'

/** A card add, with the id to try it again under, so that it is never made twice. */
interface Add {
  readonly kind: 'add'
  readonly projectId: string
  readonly columnId: string
  readonly cardId: string
  readonly title: string
}

/** What a card's sheet was holding when its save failed. */
export interface UnsavedText {
  readonly kind: 'save'
  readonly projectId: string
  /** The card the typed text was based on. */
  readonly card: Card
  readonly draft: CardDraft
  /** The timezone the draft's due date is written in. */
  readonly timeZone: string
}

/** A pin or unpin: sending it again does no harm. */
interface Pin {
  readonly kind: 'pin'
  readonly projectId: string
  readonly cardId: string
  readonly title: string
  /** What was asked for. */
  readonly isPinned: boolean
}

/** A comment or an edit of one, with its text. */
export interface CommentFailure {
  readonly kind: 'comment'
  readonly projectId: string
  readonly cardId: string
  /** The card's title. */
  readonly title: string
  /** The id to post it under again, or the comment that was edited. */
  readonly commentId: string
  readonly body: string
  /** The text the edit was made from; null for a new comment. */
  readonly base: string | null
}

export type FailedWrite =
  | CommentFailure
  | UnsavedText
  | Add
  | Pin
  /** A new order of the Today list. */
  | { readonly kind: 'order' }
  /** A move, a completion, or a Today action or its undo. */
  | { readonly kind: 'card'; readonly projectId: string; readonly cardId: string }
  /** A change to a project or its columns, or why its settings closed. */
  | { readonly kind: 'project'; readonly projectId: string }
  | { readonly kind: 'new-project'; readonly body: ProjectCreate }
  | { readonly kind: 'new-column'; readonly projectId: string; readonly body: ColumnCreate }

export type NewFailure = FailedWrite & { readonly message: string }
export type Failure = NewFailure & { readonly key: number }

export function addFailedMessage(title: string, reason: string): string {
  return `Could not add “${title}”. ${reason}`
}

/** Two failures with the same identity are one thing that failed, so only one is kept. */
function identity(failure: NewFailure | FailedWrite): string {
  const message = 'message' in failure ? failure.message : ''
  switch (failure.kind) {
    case 'save':
      return JSON.stringify([failure.kind, failure.card.id])
    case 'add':
      return JSON.stringify([failure.kind, failure.cardId])
    case 'comment':
      return JSON.stringify([failure.kind, failure.commentId])
    case 'pin':
      return JSON.stringify([failure.kind, failure.cardId])
    case 'order':
      return failure.kind
    case 'card':
      return JSON.stringify([failure.kind, failure.cardId, message])
    case 'project':
      return JSON.stringify([failure.kind, failure.projectId, message])
    case 'new-project':
      return JSON.stringify([failure.kind, failure.body])
    case 'new-column':
      return JSON.stringify([failure.kind, failure.projectId, failure.body])
    default: {
      const unknown: never = failure
      return unknown
    }
  }
}

/** The later save's typed fields over the earlier one's, so neither's text is dropped. */
function withEarlier(next: UnsavedText, earlier: UnsavedText): CardDraft {
  const base = toDraft(next.card, next.timeZone)
  const kept = mergeDraft(earlier.draft, toDraft(earlier.card, earlier.timeZone), base)
  return mergeDraft(next.draft, base, kept)
}

export const useFailuresStore = defineStore('failures', () => {
  const board = useBoardStore()
  const admin = useProjectAdminStore()
  const list = shallowRef<readonly Failure[]>([])
  const retrying = shallowRef<ReadonlySet<number>>(new Set())
  let lastKey = 0

  function report(failure: NewFailure): void {
    const id = identity(failure)
    const known = list.value.find((other) => identity(other) === id)
    let next = failure
    if (next.kind === 'save' && known?.kind === 'save') {
      next = { ...next, draft: withEarlier(next, known) }
    }
    if (known) {
      list.value = list.value.map((other) =>
        other === known ? { ...next, key: known.key } : other,
      )
      return
    }
    lastKey += 1
    list.value = [...list.value, { ...next, key: lastKey }]
  }

  function dismiss(key: number): void {
    list.value = list.value.filter((failure) => failure.key !== key)
  }

  /** Drops the failure of something that has since succeeded. */
  function resolve(write: FailedWrite): void {
    const id = identity(write)
    list.value = list.value.filter((failure) => identity(failure) !== id)
  }

  /** The text of a failed save of this card, which the caller now shows and so takes over. */
  function takeUnsaved(cardId: string): (UnsavedText & { readonly message: string }) | null {
    for (const failure of list.value) {
      if (failure.kind !== 'save' || failure.card.id !== cardId) continue
      dismiss(failure.key)
      return failure
    }
    return null
  }

  /** The failed comments of this card, which the caller now shows and so takes over. */
  function takeComments(cardId: string): readonly (CommentFailure & { message: string })[] {
    const taken: (CommentFailure & { key: number; message: string })[] = []
    for (const failure of list.value) {
      if (failure.kind !== 'comment' || failure.cardId !== cardId) continue
      if (!retrying.value.has(failure.key)) taken.push(failure)
    }
    for (const { key } of taken) dismiss(key)
    return taken
  }

  /** The id of a failed add of this title, which the caller is about to try again itself. */
  function takeAdd(columnId: string, title: string): string | null {
    for (const failure of list.value) {
      if (failure.kind !== 'add' || retrying.value.has(failure.key)) continue
      if (failure.columnId !== columnId || failure.title !== title) continue
      dismiss(failure.key)
      return failure.cardId
    }
    return null
  }

  /** Sends one again; returns the failure to keep, or null when there is nothing left to say. */
  async function sendAgain(failure: Failure): Promise<Failure | null> {
    if (failure.kind === 'add') {
      const { projectId, columnId, title, cardId } = failure
      const result = await board.createCard(projectId, columnId, title, cardId)
      if (result.status !== 'failed') return null
      return {
        ...failure,
        cardId: result.code === 'id_unavailable' ? newUuid() : cardId,
        message: addFailedMessage(title, result.message),
      }
    }
    if (failure.kind === 'comment') {
      const left = await useCommentsStore().resend(failure)
      return left ? { ...failure, ...left } : null
    }
    if (failure.kind === 'pin') {
      const { cardId, projectId, title, isPinned } = failure
      const today = useTodayStore()
      const send = isPinned ? today.pin : today.unpin
      // Said here, on the entry being retried.
      const result = await send(cardId, { projectId, title }, () => true)
      return result.status === 'failed' ? { ...failure, message: result.message } : null
    }
    if (failure.kind === 'new-project') {
      const result = await admin.createProject(failure.body)
      if (result.status !== 'failed') return null
      return { ...failure, message: `Creating “${failure.body.name}”: ${result.message}` }
    }
    if (failure.kind === 'new-column') {
      const result = await admin.createColumn(failure.projectId, failure.body)
      if (result.status !== 'failed') return null
      return { ...failure, message: `Adding “${failure.body.name}”: ${result.message}` }
    }
    return failure
  }

  /** Tries an add, a create, a pin or an unpin again. True when it is now saved. */
  async function retry(key: number): Promise<boolean> {
    const failure = list.value.find((other) => other.key === key)
    if (!failure || retrying.value.has(key)) return false
    retrying.value = new Set([...retrying.value, key])
    const left = await sendAgain(failure)
    retrying.value = new Set([...retrying.value].filter((other) => other !== key))
    if (left) list.value = list.value.map((other) => (other.key === key ? left : other))
    else dismiss(key)
    return left === null
  }

  return {
    list,
    retrying,
    report,
    dismiss,
    resolve,
    takeUnsaved,
    takeComments,
    takeAdd,
    retry,
  }
})
