// Board store: one project's columns and cards, read from Supabase under RLS.
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { supabase } from '@/lib/supabase'
import { isUuid } from '@/lib/uuid'
import type { Tables } from '@/api/types'

export type BoardProject = Pick<Tables<'projects'>, 'id' | 'name' | 'color'>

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
>

export interface Board {
  readonly project: BoardProject
  /** In board order. */
  readonly columns: readonly BoardColumn[]
  /** Flat, so one card can be replaced or moved; read them through `cardsByColumn`. */
  readonly cards: readonly BoardCard[]
}

export type BoardState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly error: string }
  | { readonly status: 'not-found' }
  | ({ readonly status: 'ready' } & Board)

/** Null when there is no such project, or RLS hides it: the two look the same. */
async function fetchBoard(projectId: string): Promise<Board | null> {
  const [project, columns, cards] = await Promise.all([
    supabase.from('projects').select('id, name, color').eq('id', projectId).maybeSingle(),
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
  if (!project.data) return null
  return { project: project.data, columns, cards }
}

function byPosition(a: BoardCard, b: BoardCard): number {
  if (a.position !== b.position) return a.position - b.position
  return a.id < b.id ? -1 : 1
}

export const useBoardStore = defineStore('board', () => {
  const state = ref<BoardState>({ status: 'loading' })

  // Only the newest load may write, so a slow earlier board never replaces a later one.
  let latestRequest = 0

  const cardsByColumn = computed<ReadonlyMap<string, readonly BoardCard[]>>(() => {
    const groups = new Map<string, BoardCard[]>()
    if (state.value.status !== 'ready') return groups
    for (const card of [...state.value.cards].sort(byPosition)) {
      const group = groups.get(card.column_id)
      if (group) group.push(card)
      else groups.set(card.column_id, [card])
    }
    return groups
  })

  /** Loads a board, or refreshes it in place when it is already the one shown. */
  async function load(projectId: string): Promise<void> {
    const request = ++latestRequest
    if (!isUuid(projectId)) {
      state.value = { status: 'not-found' }
      return
    }
    const id = projectId.toLowerCase()
    const isRefresh = state.value.status === 'ready' && state.value.project.id === id
    if (!isRefresh) state.value = { status: 'loading' }
    try {
      const board = await fetchBoard(id)
      if (request !== latestRequest) return
      state.value = board ? { status: 'ready', ...board } : { status: 'not-found' }
    } catch {
      // A failed refresh keeps the board on screen (offline read-only).
      if (request !== latestRequest || isRefresh) return
      state.value = { status: 'error', error: 'Could not load this board.' }
    }
  }

  return { state, cardsByColumn, load }
})
