// State behind the card sheet: loads the open card, holds what the user typed and runs the board
// store's writes. Typed text is never dropped, and nothing the user hasn't been shown is replaced.
import {
  computed,
  onScopeDispose,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
  type ShallowRef,
} from 'vue'
import {
  describeChanges,
  draftChanges,
  isSameDraft,
  mergeDraft,
  toDraft,
  type CardDraft,
} from '@/lib/cardForm'
import { useCardAdd, type CardAdd } from '@/composables/useCardAdd'
import { useBoardStore, type Member, type WriteResult } from '@/stores/board'
import { useFailuresStore } from '@/stores/failures'
import type { Card, CardChanges } from '@/api/types'

export type CardDetail =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | { readonly status: 'missing' }
  | {
      readonly status: 'ready'
      /** The server's card the draft is based on; saves send its version. */
      readonly card: Card
      readonly draft: CardDraft
      readonly members: readonly Member[]
      readonly timeZone: string
    }

export interface SheetProblem {
  /** The control it belongs next to. */
  readonly area: 'save' | 'move' | 'complete'
  readonly message: string
  /** What others changed that the user has not yet saved over or discarded, a sentence each. */
  readonly changes: readonly string[]
  /** The server's notes, when typed ones are about to replace them. */
  readonly theirNotes: string | null
  /** What saving does with typed text now, when it isn't simply "again". */
  readonly saveHint?: string
}

interface Failure {
  readonly area: SheetProblem['area']
  readonly message: string
  /** The server said the card was out of date. */
  readonly isStale: boolean
}

/** Others' changes, gathered until the user saves or discards. */
interface Unresolved {
  readonly lines: ReadonlyMap<string, string>
  readonly notes: string | null
}

export interface CardSheet extends CardAdd {
  readonly detail: ShallowRef<CardDetail>
  readonly problem: ComputedRef<SheetProblem | null>
  /** Good news worth announcing. */
  readonly notice: Ref<string>
  readonly isSaving: ComputedRef<boolean>
  /** Whether closing would lose something that is neither saved nor on its way. */
  readonly isDirty: ComputedRef<boolean>
  setDraft: (draft: CardDraft) => void
  retry: () => void
  save: () => Promise<void>
  move: (columnId: string) => Promise<void>
  complete: () => Promise<void>
  /** Throws away what was typed. */
  discard: () => void
}

interface Target {
  readonly projectId: () => string
  /** The card open in the sheet, or null. */
  readonly cardId: () => string | null
  /** The column a card is being added to, or null. */
  readonly addingColumnId: () => string | null
  readonly timeZone: () => string
}

interface Write {
  readonly area: SheetProblem['area']
  readonly send: () => Promise<WriteResult>
  /** Whether a card already has what was asked for, so that a lost answer doesn't matter. */
  readonly isDone: (card: Card) => boolean
  /** The form as it was sent, for a save. */
  readonly sent?: CardDraft
}

// The request field for each field a change is described by.
const SENT_AS: Readonly<Record<string, keyof CardChanges>> = {
  title: 'title',
  notes: 'body_md',
  due: 'due_at',
  priority: 'priority',
  assignee: 'assignee_id',
  critical: 'critical',
  reason: 'critical_reason',
}

const NO_CHANGES: Unresolved = { lines: new Map(), notes: null }

/** Neutral about who: it may have been the same person on another device. */
export const CHANGED_ELSEWHERE = 'This card has changed since you opened it.'

/** Without what the write itself asked for: a save its edits, a move or completion the column. */
function notOurs(changed: Unresolved, saved: CardChanges | null): Unresolved {
  const isOurs = (field: string): boolean => {
    if (!saved) return field === 'column'
    const sentAs = SENT_AS[field]
    return sentAs !== undefined && sentAs in saved
  }
  const lines = new Map([...changed.lines].filter(([field]) => !isOurs(field)))
  return { lines, notes: lines.has('notes') ? changed.notes : null }
}

export function useCardSheet(target: Target): CardSheet {
  const board = useBoardStore()
  const failures = useFailuresStore()
  const detail = shallowRef<CardDetail>({ status: 'loading' })
  const failure = shallowRef<Failure | null>(null)
  const unresolved = shallowRef<Unresolved>(NO_CHANGES)
  /** The form as last sent, while that save is on its way. */
  const inFlight = shallowRef<CardDraft | null>(null)
  /** What changed elsewhere while the card was open, until the user saves or discards. */
  const incoming = shallowRef<Unresolved>(NO_CHANGES)
  const notice = ref('')
  const savingCount = ref(0)
  const adding = useCardAdd(target)
  // Which opening of the sheet a late answer belongs to.
  let session = 0
  onScopeDispose(() => (session += 1))

  function reset(): void {
    failure.value = null
    unresolved.value = NO_CHANGES
    incoming.value = NO_CHANGES
    inFlight.value = null
    notice.value = ''
    savingCount.value = 0
  }

  async function loadCard(): Promise<void> {
    const opened = ++session
    const cardId = target.cardId()
    reset()
    detail.value = { status: 'loading' }
    if (cardId === null) return
    const projectId = target.projectId()
    // A save from an earlier opening may still be on its way: what is read now may not have it.
    const earlier = board.hasPendingWrites(cardId) ? board.settled(cardId) : null
    try {
      const [card, members] = await Promise.all([
        board.readCard(cardId),
        board.readMembers(projectId).catch((error: unknown) => error),
      ])
      if (opened !== session) return
      if (!card || card.project_id !== projectId.toLowerCase()) {
        detail.value = { status: 'missing' }
        return
      }
      // A malformed project id fails the members read, but then there is no card to show either.
      if (!Array.isArray(members)) throw members
      const timeZone = target.timeZone()
      detail.value = { status: 'ready', card, draft: toDraft(card, timeZone), members, timeZone }
      restore()
    } catch {
      if (opened === session) detail.value = { status: 'error' }
      return
    }
    if (earlier) await catchUp(opened, cardId, earlier)
  }

  /** Brings an open form up to date once an earlier save has been answered. */
  async function catchUp(opened: number, cardId: string, earlier: Promise<void>): Promise<void> {
    await earlier
    if (opened !== session) return
    const latest = await board.readCard(cardId).catch(() => null)
    if (opened !== session || !latest) return
    const changed = absorb(latest)
    const current = detail.value
    if (!changed || current.status !== 'ready') return
    // Only worth saying where it meets something typed: elsewhere the form just shows it.
    const typed = draftChanges(current.draft, current.card, current.timeZone)
    const isClash = [...changed.lines.keys()].some((field) => {
      const sent = SENT_AS[field]
      return sent !== undefined && sent in typed
    })
    if (!isClash) return
    remember(changed)
    const message = 'This card changed after you opened it.'
    failure.value = { area: 'save', message, isStale: true }
  }

  watch([target.projectId, target.cardId], loadCard, { immediate: true })

  // The profile's timezone can arrive after the card.
  watch(target.timeZone, (timeZone) => {
    const current = detail.value
    if (current.status !== 'ready') return
    const seen = toDraft(current.card, current.timeZone)
    const draft = mergeDraft(current.draft, seen, toDraft(current.card, timeZone))
    detail.value = { ...current, draft, timeZone }
  })

  /**
   * Bases the form on a newer copy of the card, keeping what was typed since `seen`. Returns what
   * differs from the copy it had, or null if this one is older.
   */
  function absorb(next: Card, seen?: CardDraft): Unresolved | null {
    const current = detail.value
    if (current.status !== 'ready' || next.version < current.card.version) return null
    const { card, timeZone } = current
    const before = toDraft(card, timeZone)
    const after = toDraft(next, timeZone)
    const lines = describeChanges(card, next, {
      columns: board.state.status === 'ready' ? board.state.columns : [],
      members: current.members,
      timeZone,
    })
    const draft = mergeDraft(current.draft, seen ?? before, after)
    if (inFlight.value) inFlight.value = mergeDraft(inFlight.value, before, after)
    detail.value = { ...current, card: next, draft }
    return { lines, notes: lines.has('notes') ? after.notes : null }
  }

  /**
   * The board has heard of a newer version than the form is based on. A form with nothing typed
   * takes it in. One with typed text stays on the version the user saw, so that saving is refused
   * and shows theirs before anything of theirs can be replaced.
   */
  async function hearOfChange(): Promise<void> {
    const opened = session
    const current = detail.value
    if (current.status !== 'ready') return
    const { id, version } = current.card
    const heard = board.findCard(id)?.version ?? 0
    // Our own write brings the card with its answer, and is no news to the user.
    if (heard <= version || savingCount.value > 0 || board.hasPendingWrites(id)) return
    if (board.isOwnChange(id, version, heard)) return
    const next = await board.peekCard(id).catch(() => null)
    const now = detail.value
    if (opened !== session || !next || now.status !== 'ready' || savingCount.value > 0) return
    if (next.version <= now.card.version) return
    const lines = describeChanges(now.card, next, {
      columns: board.state.status === 'ready' ? board.state.columns : [],
      members: now.members,
      timeZone: now.timeZone,
    })
    const isTyped = Object.keys(changes.value).length > 0
    // Nothing the form shows differs (its position, say): there is nothing to replace.
    if (!isTyped || lines.size === 0) absorb(next)
    const notes = lines.has('notes') ? toDraft(next, now.timeZone).notes : null
    // With typed text the lines are all that differs from the form's card, so they replace.
    const earlier = isTyped ? NO_CHANGES : incoming.value
    incoming.value = {
      lines: new Map([...earlier.lines, ...lines]),
      notes: notes ?? earlier.notes,
    }
  }

  function remember(changed: Unresolved): void {
    unresolved.value = {
      lines: new Map([...unresolved.value.lines, ...changed.lines]),
      notes: changed.notes ?? unresolved.value.notes,
    }
  }

  /** Puts back text whose save failed after the sheet that held it had gone. */
  function restore(): void {
    const current = detail.value
    if (current.status !== 'ready') return
    const lost = failures.takeUnsaved(current.card.id)
    if (!lost) return
    const { card, timeZone } = current
    const typed = mergeDraft(lost.draft, toDraft(lost.card, timeZone), toDraft(card, timeZone))
    // What has been typed in this opening wins over what was lost from the earlier one.
    const draft = mergeDraft(current.draft, toDraft(card, timeZone), typed)
    detail.value = { ...current, draft }
    const lines = describeChanges(lost.card, card, {
      columns: board.state.status === 'ready' ? board.state.columns : [],
      members: current.members,
      timeZone,
    })
    remember({ lines, notes: lines.has('notes') ? toDraft(card, timeZone).notes : null })
    failure.value = { area: 'save', message: lost.message, isStale: false }
  }

  // Such a save can also fail while the card is open again.
  watch(() => failures.list, restore)

  async function run({ area, send, isDone, sent }: Write): Promise<void> {
    const current = detail.value
    if (current.status !== 'ready') return
    const opened = session
    const { card, timeZone } = current
    notice.value = ''
    savingCount.value += 1
    if (sent) inFlight.value = sent
    const result = await send()
    if (result.status === 'abandoned') return
    const landed =
      result.status === 'saved' ? result.card : result.current && isDone(result.current)
    // A save that landed reads as the form did, so it is seen even if the sheet has gone.
    if (landed && result.status === 'failed' && result.current && (sent || opened === session)) {
      board.noteSaved(card.id, result.current.version)
    }
    if (opened !== session) {
      if (result.status !== 'failed' || landed) return
      const projectId = card.project_id
      if (sent) {
        const message = `“${card.title}” was not saved. ${result.message}`
        failures.report({ kind: 'save', projectId, card, draft: sent, timeZone, message })
      } else {
        const message = `Could not ${area} “${card.title}”. ${result.message}`
        failures.report({ kind: 'card', projectId, cardId: card.id, message })
      }
      return
    }
    savingCount.value -= 1
    const now = detail.value
    if (now.status !== 'ready') return
    const saved = result.status === 'saved' ? result.card : result.current
    if (landed && saved) {
      const changed = absorb(saved, sent)
      if (sent) inFlight.value = null
      if (area === 'save') {
        incoming.value = NO_CHANGES
        unresolved.value = NO_CHANGES
        failure.value = null
      } else if (failure.value?.area !== 'save') {
        failure.value = null
      }
      // A lost answer, or completing an already-done card, can bring back what others did.
      if (changed) remember(notOurs(changed, sent ? draftChanges(sent, card, timeZone) : null))
      // A save that failed is still not saved. Others' changes stay until a save or a discard.
      if (unresolved.value.lines.size && failure.value === null) {
        const message = 'This card was changed somewhere else.'
        failure.value = { area: 'save', message, isStale: true }
      }
      notice.value = { save: 'Saved.', move: 'Moved.', complete: 'Completed.' }[area]
      return
    }
    if (result.status !== 'failed') return
    if (sent) inFlight.value = null
    const latest = result.current
    const gone = `${result.message} What you typed is still here to copy.`
    const changed = latest ? absorb(latest) : null
    if (changed) remember(changed)
    failure.value = {
      area,
      message: latest === null ? gone : result.message,
      isStale: changed !== null && result.code !== null,
    }
  }

  const changes = computed(() => {
    const current = detail.value
    if (current.status !== 'ready') return {}
    return draftChanges(current.draft, current.card, current.timeZone)
  })

  const isDirty = computed(() => {
    if (target.addingColumnId() !== null) return adding.newTitle.value.trim() !== ''
    const current = detail.value
    if (current.status !== 'ready') return false
    if (inFlight.value) return !isSameDraft(current.draft, inFlight.value)
    return Object.keys(changes.value).length > 0
  })

  watch(
    () => {
      const current = detail.value
      if (current.status !== 'ready') return null
      const { id } = current.card
      const heard = board.findCard(id)?.version
      // Looked at again when a write of ours is answered, and when typed text is taken back.
      return `${heard}:${savingCount.value}:${board.hasPendingWrites(id)}:${isDirty.value}`
    },
    () => {
      hearOfChange().catch(() => undefined)
    },
  )

  const problem = computed((): SheetProblem | null => {
    const current = detail.value
    if (current.status !== 'ready') return null
    if (!failure.value) {
      const { lines, notes } = incoming.value
      if (lines.size === 0) return null
      const isOverwriting = notes !== null && current.draft.notes !== notes
      return {
        area: 'save',
        message: CHANGED_ELSEWHERE,
        changes: [...lines.values()],
        theirNotes: isDirty.value && isOverwriting ? notes : null,
        // A form left on the older card is refused once, which shows theirs again.
        saveHint:
          (board.findCard(current.card.id)?.version ?? 0) > current.card.version
            ? 'Saving will ask you first.'
            : 'Save to use it.',
      }
    }
    const { area, message, isStale } = failure.value
    const { lines, notes } = unresolved.value
    const isOverwriting = notes !== null && current.draft.notes !== notes
    return {
      area,
      message,
      changes:
        lines.size === 0 && isStale
          ? ['Nothing you can see here has changed.']
          : [...lines.values()],
      theirNotes: isOverwriting ? notes : null,
    }
  })

  async function save(): Promise<void> {
    const current = detail.value
    if (current.status !== 'ready') return
    const edits = changes.value
    if (Object.keys(edits).length === 0) return
    if (edits.title === '') {
      failure.value = { area: 'save', message: 'A title is needed.', isStale: false }
      return
    }
    const { card, draft, timeZone } = current
    await run({
      area: 'save',
      sent: draft,
      send: () => board.updateCard(card.id, edits, card.version),
      isDone: (other) => Object.keys(draftChanges(draft, other, timeZone)).length === 0,
    })
  }

  async function move(columnId: string): Promise<void> {
    const current = detail.value
    if (current.status !== 'ready') return
    const { id, version } = current.card
    await run({
      area: 'move',
      send: () => board.moveCard(id, columnId, { version }),
      isDone: (other) => other.column_id === columnId,
    })
  }

  async function complete(): Promise<void> {
    const current = detail.value
    if (current.status !== 'ready') return
    const { id, version } = current.card
    await run({
      area: 'complete',
      send: () => board.completeCard(id, version),
      isDone: (other) => other.completed_at !== null,
    })
  }

  return {
    ...adding,
    detail,
    problem,
    notice,
    isSaving: computed(() => savingCount.value > 0),
    isDirty,
    setDraft(draft: CardDraft): void {
      const current = detail.value
      if (current.status === 'ready') detail.value = { ...current, draft }
    },
    retry(): void {
      loadCard().catch(() => undefined)
    },
    save,
    move,
    complete,
    discard(): void {
      // Others' changes go with the sheet, which closes: loading the next card resets them.
      adding.newTitle.value = ''
      const current = detail.value
      if (current.status !== 'ready') return
      // A save on its way is not discarded: the form goes back to what was sent.
      const draft = inFlight.value ?? toDraft(current.card, current.timeZone)
      detail.value = { ...current, draft }
    },
  }
}
