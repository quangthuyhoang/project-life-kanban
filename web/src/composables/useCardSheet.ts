// State behind the card sheet: loads the open card, holds what the user typed and runs the board
// store's writes, keeping typed text whenever the card changed underneath.
import { computed, ref, shallowRef, watch, type ComputedRef, type Ref, type ShallowRef } from 'vue'
import { describeChanges, draftChanges, rebaseDraft, toDraft, type CardDraft } from '@/lib/cardForm'
import { useBoardStore, type Member, type WriteResult } from '@/stores/board'
import type { Card } from '@/api/types'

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
  /** What differs on the server, one sentence each. */
  readonly changes: readonly string[]
  /** The server's notes, when they differ from the typed ones that are about to replace them. */
  readonly theirNotes: string | null
}

export interface CardSheet {
  readonly detail: ShallowRef<CardDetail>
  readonly problem: ShallowRef<SheetProblem | null>
  /** Good news worth announcing. */
  readonly notice: Ref<string>
  readonly isSaving: ComputedRef<boolean>
  readonly isDirty: ComputedRef<boolean>
  readonly newTitle: Ref<string>
  readonly addProblems: ShallowRef<readonly string[]>
  /** A write that failed after its sheet was gone. */
  readonly boardProblem: Ref<string>
  setDraft: (draft: CardDraft) => void
  retry: () => void
  save: () => Promise<void>
  move: (columnId: string) => Promise<void>
  complete: () => Promise<void>
  add: () => Promise<void>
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

export function useCardSheet(target: Target): CardSheet {
  const board = useBoardStore()
  const detail = shallowRef<CardDetail>({ status: 'loading' })
  const problem = shallowRef<SheetProblem | null>(null)
  const notice = ref('')
  const savingCount = ref(0)
  const newTitle = ref('')
  const addProblems = shallowRef<readonly string[]>([])
  const boardProblem = ref('')
  // Which opening of the sheet a late answer belongs to.
  let cardSession = 0
  let addSession = 0

  async function loadCard(): Promise<void> {
    const session = ++cardSession
    const cardId = target.cardId()
    problem.value = null
    notice.value = ''
    savingCount.value = 0
    detail.value = { status: 'loading' }
    if (cardId === null) return
    boardProblem.value = ''
    const projectId = target.projectId()
    try {
      const [card, members] = await Promise.all([
        board.readCard(cardId),
        board.readMembers(projectId).catch((error: unknown) => error),
      ])
      if (session !== cardSession) return
      if (!card || card.project_id !== projectId.toLowerCase()) {
        detail.value = { status: 'missing' }
        return
      }
      // A malformed project id fails the members read, but then there is no card to show either.
      if (!Array.isArray(members)) throw members
      const timeZone = target.timeZone()
      detail.value = { status: 'ready', card, draft: toDraft(card, timeZone), members, timeZone }
    } catch {
      if (session === cardSession) detail.value = { status: 'error' }
    }
  }

  watch([target.projectId, target.cardId], loadCard, { immediate: true })

  watch(target.addingColumnId, (columnId) => {
    addSession += 1
    newTitle.value = ''
    addProblems.value = []
    if (columnId !== null) boardProblem.value = ''
  })

  // The profile's timezone can arrive after the card.
  watch(target.timeZone, (timeZone) => {
    const current = detail.value
    if (current.status !== 'ready') return
    const { card, draft } = current
    const next = rebaseDraft(draft, card, card, current.timeZone, timeZone)
    detail.value = { ...current, draft: next, timeZone }
  })

  /** Bases the form on a newer copy of the card, keeping typed text. */
  function advance(next: Card): void {
    const current = detail.value
    if (current.status !== 'ready' || next.version < current.card.version) return
    const draft = rebaseDraft(current.draft, current.card, next, current.timeZone)
    detail.value = { ...current, card: next, draft }
  }

  function changesSince(next: Card): string[] {
    const current = detail.value
    if (current.status !== 'ready') return []
    return describeChanges(current.card, next, {
      columns: board.state.status === 'ready' ? board.state.columns : [],
      members: current.members,
      timeZone: current.timeZone,
    })
  }

  async function run(area: SheetProblem['area'], write: () => Promise<WriteResult>): Promise<void> {
    const current = detail.value
    if (current.status !== 'ready') return
    const session = cardSession
    const { title } = current.card
    problem.value = null
    notice.value = ''
    savingCount.value += 1
    const result = await write()
    if (result.status === 'abandoned') return
    if (session !== cardSession) {
      if (result.status === 'failed') boardProblem.value = `“${title}”: ${result.message}`
      return
    }
    savingCount.value -= 1
    const now = detail.value
    if (now.status !== 'ready') return
    if (result.status === 'saved') {
      // Completing an already-done card answers with whatever others have made of it since.
      const others = area === 'complete' && result.card.version > now.card.version + 1
      const changes = others ? changesSince(result.card) : []
      advance(result.card)
      const done = { save: 'Saved.', move: 'Moved.', complete: 'Completed.' }[area]
      notice.value = [done, ...changes].join(' ')
      return
    }
    const { message, current: latest } = result
    if (latest === null) {
      const gone = `${message} What you typed is still here to copy.`
      problem.value = { area, message: gone, changes: [], theirNotes: null }
      return
    }
    if (latest === undefined) {
      problem.value = { area, message, changes: [], theirNotes: null }
      return
    }
    const changes = changesSince(latest)
    const notesChanged = latest.body_md !== now.card.body_md
    advance(latest)
    const after = detail.value
    const isOverwriting = after.status === 'ready' && after.draft.notes !== latest.body_md
    problem.value = {
      area,
      message,
      changes: changes.length > 0 ? changes : ['Nothing you can see here has changed.'],
      theirNotes: notesChanged && isOverwriting ? latest.body_md : null,
    }
  }

  const changes = computed(() => {
    const current = detail.value
    if (current.status !== 'ready') return {}
    return draftChanges(current.draft, current.card, current.timeZone)
  })

  async function save(): Promise<void> {
    const current = detail.value
    if (current.status !== 'ready') return
    const edits = changes.value
    if (Object.keys(edits).length === 0) return
    if (edits.title === '') {
      problem.value = { area: 'save', message: 'A title is needed.', changes: [], theirNotes: null }
      return
    }
    const { id, version } = current.card
    await run('save', () => board.updateCard(id, edits, version))
  }

  async function move(columnId: string): Promise<void> {
    const current = detail.value
    if (current.status !== 'ready') return
    const { id, version } = current.card
    await run('move', () => board.moveCard(id, columnId, { version }))
  }

  async function complete(): Promise<void> {
    const current = detail.value
    if (current.status !== 'ready') return
    const { id, version } = current.card
    await run('complete', () => board.completeCard(id, version))
  }

  async function add(): Promise<void> {
    const columnId = target.addingColumnId()
    const title = newTitle.value.trim()
    if (columnId === null || title === '') return
    const session = addSession
    newTitle.value = ''
    const result = await board.createCard(target.projectId().toLowerCase(), columnId, title)
    if (result.status !== 'failed') return
    const message = `Could not add “${title}”. ${result.message}`
    if (session !== addSession) {
      boardProblem.value = message
      return
    }
    addProblems.value = [...addProblems.value, message]
    if (newTitle.value === '') newTitle.value = title
  }

  return {
    detail,
    problem,
    notice,
    isSaving: computed(() => savingCount.value > 0),
    isDirty: computed(() =>
      target.addingColumnId() === null
        ? Object.keys(changes.value).length > 0
        : newTitle.value.trim() !== '',
    ),
    newTitle,
    addProblems,
    boardProblem,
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
    add,
    discard(): void {
      newTitle.value = ''
      const current = detail.value
      if (current.status !== 'ready') return
      detail.value = { ...current, draft: toDraft(current.card, current.timeZone) }
    },
  }
}
