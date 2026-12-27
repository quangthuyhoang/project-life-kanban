// Board store: one project's columns and cards, read from Supabase under RLS, and every card write
// (optimistic here, saved through api/client.ts). Call these actions rather than the client.
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import {
  completeCard as postComplete,
  createCard as postCard,
  updateCard as patchCard,
} from '@/api/client'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { endPosition } from '@/lib/positions'
import { supabase } from '@/lib/supabase'
import { within } from '@/lib/timeout'
import { isUuid, newUuid } from '@/lib/uuid'
import { useAuthStore } from '@/stores/auth'
import { createCardWrites, type WriteResult } from '@/stores/cardWrites'
import type { CardDraft } from '@/lib/cardForm'
import type { Card, CardChanges, MemberRole, Tables } from '@/api/types'

export type { WriteResult } from '@/stores/cardWrites'

/** A read that takes longer than this has failed: supabase-js would wait for ever. */
export const READ_TIMEOUT_MS = 10_000

export type BoardProject = Pick<
  Tables<'projects'>,
  'id' | 'name' | 'color' | 'icon' | 'archived_at' | 'is_private_inbox'
>

export type BoardColumn = Pick<Tables<'board_columns'>, 'id' | 'name' | 'category' | 'position'>

export type BoardCard = Pick<
  Tables<'cards'>,
  | 'id'
  | 'column_id'
  | 'title'
  | 'position'
  | 'priority'
  | 'due_at'
  | 'critical'
  | 'critical_reason'
  | 'completed_at'
  | 'version'
> & {
  /** Set on the stand-in for a card the server has not confirmed yet. */
  readonly isPending?: boolean
}

export interface Board {
  readonly project: BoardProject
  /** The signed-in user's role here; null when unknown. */
  readonly role: MemberRole | null
  /** In board order. */
  readonly columns: readonly BoardColumn[]
  /** As the server has them, without writes still on their way; read `cards` for what to show. */
  readonly cards: readonly BoardCard[]
}

export type BoardState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly error: string }
  | { readonly status: 'not-found' }
  | ({ readonly status: 'ready' } & Board)

export interface Member {
  readonly userId: string
  readonly name: string
}

/** What a card's sheet was holding when its save failed after the sheet had gone. */
export interface Unsaved {
  readonly projectId: string
  /** The card the typed text was based on. */
  readonly card: Card
  readonly draft: CardDraft
  readonly message: string
}

/** True while the server has not confirmed the card: it can't be opened or moved. */
export function isPendingCard(cardId: string): boolean {
  return useBoardStore().isPendingCard(cardId)
}

function toBoardCard(card: Card): BoardCard {
  const { id, column_id, title, position, priority, due_at } = card
  const { critical, critical_reason, completed_at, version } = card
  return {
    id,
    column_id,
    title,
    position,
    priority,
    due_at,
    critical,
    critical_reason,
    completed_at,
    version,
  }
}

/** Null when there is no such project, or RLS hides it: the two look the same. */
async function fetchBoard(projectId: string, userId: string | null): Promise<Board | null> {
  const [project, membership, columns, cards] = await Promise.all([
    supabase
      .from('projects')
      .select('id, name, color, icon, archived_at, is_private_inbox')
      .eq('id', projectId)
      .maybeSingle(),
    userId === null
      ? null
      : supabase
          .from('project_members')
          .select('role')
          .eq('project_id', projectId)
          .eq('user_id', userId)
          .maybeSingle(),
    fetchAllRows((from, to) =>
      supabase
        .from('board_columns')
        .select('id, name, category, position', { count: 'exact' })
        .eq('project_id', projectId)
        .order('position')
        .order('id')
        .range(from, to),
    ),
    fetchAllRows((from, to) =>
      supabase
        .from('cards')
        .select(
          'id, column_id, title, position, priority, due_at, critical, critical_reason, completed_at, version',
          { count: 'exact' },
        )
        .eq('project_id', projectId)
        .order('position')
        .order('id')
        .range(from, to),
    ),
  ])
  if (project.error) throw project.error
  if (membership?.error) throw membership.error
  if (!project.data) return null
  return { project: project.data, role: membership?.data?.role ?? null, columns, cards }
}

export function byPosition(
  a: Pick<BoardCard, 'id' | 'position'>,
  b: Pick<BoardCard, 'id' | 'position'>,
): number {
  if (a.position !== b.position) return a.position - b.position
  return a.id < b.id ? -1 : 1
}

export const useBoardStore = defineStore('board', () => {
  const auth = useAuthStore()
  const state = ref<BoardState>({ status: 'loading' })
  const unsaved = ref<readonly Unsaved[]>([])

  // Only the newest load may write, so a slow earlier board never replaces a later one.
  let latestRequest = 0
  // The project whose outcome (board, error or not found) is in `state`.
  let shownId: string | null = null
  // Server answers, kept so that a load which started before one cannot undo it.
  const answered = new Map<string, { seq: number; projectId: string; card: BoardCard }>()
  // The same for the project and column writes (stores/projectAdmin.ts), which have no versions.
  const answeredProjects = new Map<string, { seq: number; project: BoardProject }>()
  const answeredColumns = new Map<string, { seq: number; projectId: string; column: BoardColumn }>()

  const writes = createCardWrites({
    userId: () => auth.user?.id,
    accept,
    fetchCard,
    reloadBoard: () => {
      const board = state.value
      if (board.status === 'ready') refresh(board.project.id).catch(() => undefined)
    },
  })

  /** The cards to show: the server's, with writes still on their way applied on top. */
  const cards = computed<readonly BoardCard[]>(() => {
    if (state.value.status !== 'ready') return []
    const columnIds = new Set(state.value.columns.map((column) => column.id))
    const shown = new Map<string, BoardCard>(state.value.cards.map((card) => [card.id, card]))
    for (const { cardId, patch, created } of writes.pending.value) {
      const card = shown.get(cardId) ?? created
      if (card && columnIds.has(card.column_id)) shown.set(cardId, { ...card, ...patch })
    }
    return [...shown.values()]
  })

  const cardsByColumn = computed<ReadonlyMap<string, readonly BoardCard[]>>(() => {
    const groups = new Map<string, BoardCard[]>()
    for (const card of [...cards.value].sort(byPosition)) {
      const group = groups.get(card.column_id)
      if (group) group.push(card)
      else groups.set(card.column_id, [card])
    }
    return groups
  })

  function findCard(cardId: string): BoardCard | undefined {
    return cards.value.find((card) => card.id === cardId)
  }

  /** A loaded list, keeping any answer that arrived while it was being read. */
  function withAnswers(
    loaded: readonly BoardCard[],
    projectId: string,
    since: number,
  ): readonly BoardCard[] {
    const merged = new Map(loaded.map((card) => [card.id, card]))
    for (const [id, answer] of answered) {
      if (answer.seq <= since || answer.projectId !== projectId) continue
      const other = merged.get(id)
      if (!other || other.version < answer.card.version) merged.set(id, answer.card)
    }
    return [...merged.values()]
  }

  function withColumn(columns: readonly BoardColumn[], next: BoardColumn): BoardColumn[] {
    return [...columns.filter((column) => column.id !== next.id), next].sort(byPosition)
  }

  /** A loaded board's project and columns, keeping writes answered while it was being read. */
  function withSettings(loaded: Board, since: number): Board {
    const answer = answeredProjects.get(loaded.project.id)
    let { columns } = loaded
    for (const { seq, projectId, column } of answeredColumns.values()) {
      if (seq > since && projectId === loaded.project.id) columns = withColumn(columns, column)
    }
    return {
      ...loaded,
      project: answer && answer.seq > since ? answer.project : loaded.project,
      columns,
    }
  }

  /** Takes in the project as the server returned it from a write. */
  function acceptProject(project: BoardProject): void {
    const { id, name, color, icon, archived_at, is_private_inbox } = project
    const next = { id, name, color, icon, archived_at, is_private_inbox }
    answeredProjects.set(id, { seq: writes.tick(), project: next })
    const board = state.value
    if (board.status === 'ready' && board.project.id === id) {
      state.value = { ...board, project: next }
    }
  }

  /** Takes in a column as the server returned it from a write. */
  function acceptColumn(column: BoardColumn & { readonly project_id: string }): void {
    const { id, name, category, position, project_id: projectId } = column
    const next = { id, name, category, position }
    answeredColumns.set(id, { seq: writes.tick(), projectId, column: next })
    const board = state.value
    if (board.status === 'ready' && board.project.id === projectId) {
      state.value = { ...board, columns: withColumn(board.columns, next) }
    }
  }

  /** Takes in a full card the server returned; never replaces a newer version with an older. */
  function accept(card: Card): void {
    const next = toBoardCard(card)
    const known = answered.get(card.id)
    if (!known || known.card.version <= next.version) {
      answered.set(card.id, { seq: writes.tick(), projectId: card.project_id, card: next })
    }
    const board = state.value
    if (board.status !== 'ready' || board.project.id !== card.project_id) return
    const current = board.cards.find((other) => other.id === card.id)
    if (current && current.version > next.version) return
    state.value = {
      ...board,
      cards: current
        ? board.cards.map((other) => (other.id === card.id ? next : other))
        : [...board.cards, next],
    }
  }

  function forget(cardId: string): void {
    answered.delete(cardId)
    const board = state.value
    if (board.status !== 'ready') return
    state.value = { ...board, cards: board.cards.filter((card) => card.id !== cardId) }
  }

  /**
   * Loads a board, or refreshes it silently when it is already the one shown. False means it failed
   * and is worth trying again.
   */
  async function load(projectId: string): Promise<boolean> {
    const request = ++latestRequest
    if (!isUuid(projectId)) {
      state.value = { status: 'not-found' }
      return true
    }
    const id = projectId.toLowerCase()
    const isRefresh = state.value.status !== 'loading' && shownId === id
    if (!isRefresh) state.value = { status: 'loading' }
    const since = writes.now()
    try {
      const board = await fetchBoard(id, auth.user?.id ?? null)
      if (request !== latestRequest) return true
      shownId = id
      state.value = board
        ? {
            status: 'ready',
            ...withSettings(board, since),
            cards: withAnswers(board.cards, id, since),
          }
        : { status: 'not-found' }
      return true
    } catch {
      // A failed refresh keeps what is on screen (offline read-only).
      if (request !== latestRequest) return true
      if (!isRefresh) {
        shownId = id
        state.value = { status: 'error', error: 'Could not load this board.' }
      }
      return false
    }
  }

  /** Loads again after an error, showing the loading state since the user asked for it. */
  async function retry(projectId: string): Promise<void> {
    if (state.value.status === 'error') state.value = { status: 'loading' }
    await load(projectId)
  }

  /** Refreshes the board on screen if it is this project's. */
  async function refresh(projectId: string): Promise<void> {
    const board = state.value
    if (board.status === 'ready' && board.project.id === projectId) await load(projectId)
  }

  /** Reads one full card into the board; null when there is none for this user. */
  async function fetchCard(cardId: string): Promise<Card | null> {
    if (!isUuid(cardId)) return null
    const { data, error } = await within(
      READ_TIMEOUT_MS,
      supabase.from('cards').select('*').eq('id', cardId).maybeSingle(),
    )
    if (error) throw error
    if (data) accept(data)
    else forget(cardId)
    return data
  }

  /**
   * The card for a form to edit, or null when there is none. Saves made from the form are sent on
   * the version returned here. Throws if it can't be read.
   */
  function readCard(cardId: string): Promise<Card | null> {
    writes.markRead(cardId)
    return fetchCard(cardId)
  }

  /** The project's members by name, for the assignee list. Throws if they can't be read. */
  async function readMembers(projectId: string): Promise<readonly Member[]> {
    const { data, error } = await within(
      READ_TIMEOUT_MS,
      supabase
        .from('project_members')
        .select('user_id, profiles!project_members_user_id_fkey(display_name)')
        .eq('project_id', projectId),
    )
    if (error) throw error
    return data
      .map((row) => ({ userId: row.user_id, name: row.profiles.display_name }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  function endOfColumn(columnId: string): number {
    return endPosition((cardsByColumn.value.get(columnId) ?? []).map((card) => card.position))
  }

  function isPending(cardId: string): boolean {
    return findCard(cardId)?.isPending === true
  }

  function notReady(): Promise<WriteResult> {
    const message = 'That card is not ready yet.'
    return Promise.resolve({ status: 'failed', message, code: null })
  }

  /**
   * Adds a card at the end of a column. Pass the same `id` again to retry an add whose outcome is
   * unknown: the server then answers with the card it already made.
   */
  function createCard(
    projectId: string,
    columnId: string,
    title: string,
    id: string = newUuid(),
  ): Promise<WriteResult> {
    const created: BoardCard = {
      id,
      column_id: columnId,
      title,
      position: endOfColumn(columnId),
      priority: 0,
      due_at: null,
      critical: false,
      critical_reason: null,
      completed_at: null,
      version: 0,
      isPending: true,
    }
    return writes.create(`column:${columnId}`, created, () =>
      postCard(projectId, { id, title, column_id: columnId }),
    )
  }

  /** What an edit or move will look like on the board. */
  function preview(card: BoardCard | undefined, changes: CardChanges): Partial<BoardCard> {
    const { title, priority, due_at, critical, critical_reason, column_id, position } = changes
    let patch: Partial<BoardCard> = {
      ...(title !== undefined && { title }),
      ...(priority !== undefined && { priority }),
      ...(due_at !== undefined && { due_at }),
      ...(critical !== undefined && { critical }),
      ...(critical_reason !== undefined && { critical_reason }),
      ...(column_id !== undefined && { column_id }),
      ...(position !== undefined && position !== null && { position }),
    }
    const board = state.value
    if (!card || board.status !== 'ready') return patch
    if (column_id === undefined || column_id === card.column_id) return patch
    const category = (id: string): string | undefined =>
      board.columns.find((column) => column.id === id)?.category
    const isDone = category(column_id) === 'done'
    if (position === undefined) patch = { ...patch, position: endOfColumn(column_id) }
    if (isDone !== (category(card.column_id) === 'done')) {
      patch = { ...patch, completed_at: isDone ? new Date().toISOString() : null }
    }
    return patch
  }

  /**
   * Edits and/or moves a card. `version` is the one a form was showing; leave it out for a change
   * made on the board itself.
   */
  function updateCard(
    cardId: string,
    changes: CardChanges,
    version?: number,
  ): Promise<WriteResult> {
    const card = findCard(cardId)
    const base = version ?? card?.version
    if (base === undefined || isPending(cardId)) return notReady()
    return writes.edit({
      cardId,
      version: base,
      isFromForm: version !== undefined,
      patch: preview(card, changes),
      send: async (sent) => {
        const saved = await patchCard(cardId, { ...changes, version: sent })
        // Placing a card can renumber its column, which changes other cards' positions and versions.
        if (changes.position !== undefined) refresh(saved.project_id).catch(() => undefined)
        return saved
      },
      isOurs: () => true,
    })
  }

  /** Moves a card to a column: to its end, or to `position` (see lib/positions.ts). */
  function moveCard(
    cardId: string,
    columnId: string,
    options: { readonly position?: number; readonly version?: number } = {},
  ): Promise<WriteResult> {
    const { position, version } = options
    const changes = { column_id: columnId, ...(position !== undefined && { position }) }
    return updateCard(cardId, changes, version)
  }

  /** Moves a card to the first done column. */
  function completeCard(cardId: string, version?: number): Promise<WriteResult> {
    const card = findCard(cardId)
    const base = version ?? card?.version
    if (base === undefined || isPending(cardId)) return notReady()
    const board = state.value
    const columns = board.status === 'ready' ? board.columns : []
    const done = columns.find((column) => column.category === 'done')
    const isDone = columns.find((column) => column.id === card?.column_id)?.category === 'done'
    return writes.edit({
      cardId,
      version: base,
      isFromForm: version !== undefined,
      patch: done && !isDone ? preview(card, { column_id: done.id }) : {},
      send: (sent) => postComplete(cardId, sent),
      // An already-done card comes back whatever version we sent, others' edits included.
      isOurs: (saved, sent) => saved.version === sent + 1,
    })
  }

  /** Keeps typed text whose save failed after its sheet had gone, until it is shown again. */
  function keepUnsaved(entry: Unsaved): void {
    unsaved.value = [...unsaved.value.filter((other) => other.card.id !== entry.card.id), entry]
  }

  function dropUnsaved(cardId: string): void {
    unsaved.value = unsaved.value.filter((entry) => entry.card.id !== cardId)
  }

  return {
    state,
    cards,
    cardsByColumn,
    findCard,
    load,
    retry,
    refresh,
    acceptProject,
    acceptColumn,
    readCard,
    readMembers,
    savingIds: writes.savingIds,
    isPendingCard: isPending,
    hasPendingWrites: writes.hasPending,
    settled: writes.settled,
    unsaved,
    keepUnsaved,
    dropUnsaved,
    createCard,
    updateCard,
    moveCard,
    completeCard,
  }
})
