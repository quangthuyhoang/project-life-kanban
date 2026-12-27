// Activity store: card events read from Supabase under RLS, newest first, for one card, one project
// or the latest line on Today. Reorders within a column are left out by the query, so a page is
// always a full page.
import { shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { supabase } from '@/lib/supabase'
import { LIST_TIMEOUT_MS, within } from '@/lib/timeout'
import type { ActivityNames } from '@/lib/activity'
import { useBoardStore } from '@/stores/board'
import type { Tables } from '@/api/types'

export const ACTIVITY_PAGE_SIZE = 25

// A move within a column changes only `position`; every other move names the column.
export const WITHOUT_REORDERS = 'kind.neq.moved,diff->column_id.not.is.null'

const COLUMNS =
  'id, project_id, card_id, actor_id, origin, kind, diff, created_at, ' +
  'profiles!card_events_actor_id_fkey(display_name), cards(title)'

export type ActivityEvent = Pick<
  Tables<'card_events'>,
  'id' | 'project_id' | 'card_id' | 'actor_id' | 'origin' | 'kind' | 'diff' | 'created_at'
> & {
  readonly profiles: { readonly display_name: string } | null
  readonly cards: { readonly title: string } | null
}

/** One card's history, or, with no card, its whole project's. */
export interface FeedScope {
  readonly projectId: string
  readonly cardId: string | null
}

export type Feed =
  | { readonly status: 'loading' }
  | { readonly status: 'error' }
  | {
      readonly status: 'ready'
      readonly events: readonly ActivityEvent[]
      readonly names: ActivityNames
      readonly hasMore: boolean
      readonly isLoadingMore: boolean
      readonly isMoreFailed: boolean
    }

export interface LatestActivity {
  readonly event: ActivityEvent
  readonly names: ActivityNames
}

const keyOf = ({ projectId, cardId }: FeedScope): string =>
  cardId === null ? `project:${projectId}` : `card:${cardId}`

/** Newest first, from below `beforeId`, with one row more than a page to tell whether more follow. */
async function readPage(scope: FeedScope, beforeId: number | null): Promise<ActivityEvent[]> {
  const all = supabase.from('card_events').select(COLUMNS).or(WITHOUT_REORDERS)
  const scoped =
    scope.cardId === null ? all.eq('project_id', scope.projectId) : all.eq('card_id', scope.cardId)
  // By id, not offset: what is added meanwhile can't shift a page and repeat or skip a row.
  const paged = beforeId === null ? scoped : scoped.lt('id', beforeId)
  const { data, error } = await within(
    LIST_TIMEOUT_MS,
    paged
      .order('id', { ascending: false })
      .limit(ACTIVITY_PAGE_SIZE + 1)
      .overrideTypes<ActivityEvent[], { merge: false }>(),
  )
  if (error) throw error
  return data
}

async function readNames(projectId: string): Promise<ActivityNames> {
  const [columns, members] = await Promise.all([
    within(
      LIST_TIMEOUT_MS,
      supabase.from('board_columns').select('id, name').eq('project_id', projectId),
    ),
    useBoardStore().readMembers(projectId),
  ])
  if (columns.error) throw columns.error
  return {
    columns: new Map(columns.data.map((column) => [column.id, column.name])),
    people: new Map(members.map((member) => [member.userId, member.name])),
  }
}

export const useActivityStore = defineStore('activity', () => {
  const feeds = shallowRef<ReadonlyMap<string, Feed>>(new Map())
  const latest = shallowRef<LatestActivity | null>(null)
  const requests = new Map<string, number>()
  let latestRequest = 0

  function feed(scope: FeedScope): Feed {
    return feeds.value.get(keyOf(scope)) ?? { status: 'loading' }
  }

  function set(scope: FeedScope, next: Feed): void {
    feeds.value = new Map([...feeds.value, [keyOf(scope), next]])
  }

  /** Reads the newest page again, keeping older pages already shown. False means it failed. */
  async function load(scope: FeedScope): Promise<boolean> {
    const key = keyOf(scope)
    const request = (requests.get(key) ?? 0) + 1
    requests.set(key, request)
    try {
      const [rows, names] = await Promise.all([readPage(scope, null), readNames(scope.projectId)])
      if (requests.get(key) !== request) return true
      const events = rows.slice(0, ACTIVITY_PAGE_SIZE)
      const hasMore = rows.length > ACTIVITY_PAGE_SIZE
      const shown = feed(scope)
      const oldest = events.at(-1)
      const newestShown = shown.status === 'ready' ? shown.events[0] : undefined
      // Older pages stay only if they join up with the new one: a gap would hide events.
      const isJoined =
        hasMore && oldest !== undefined && newestShown !== undefined && newestShown.id >= oldest.id
      const older =
        isJoined && shown.status === 'ready'
          ? shown.events.filter((event) => event.id < oldest.id)
          : []
      set(scope, {
        status: 'ready',
        events: [...events, ...older],
        names,
        hasMore: older.length > 0 && shown.status === 'ready' ? shown.hasMore : hasMore,
        isLoadingMore: shown.status === 'ready' && shown.isLoadingMore,
        isMoreFailed: false,
      })
      return true
    } catch {
      if (requests.get(key) !== request) return true
      // What was loaded stays on screen.
      if (feed(scope).status !== 'ready') set(scope, { status: 'error' })
      return false
    }
  }

  async function retry(scope: FeedScope): Promise<void> {
    if (feed(scope).status === 'error') set(scope, { status: 'loading' })
    await load(scope)
  }

  async function loadMore(scope: FeedScope): Promise<void> {
    const shown = feed(scope)
    if (shown.status !== 'ready' || !shown.hasMore || shown.isLoadingMore) return
    const cursor = shown.events.at(-1)?.id
    if (cursor === undefined) return
    set(scope, { ...shown, isLoadingMore: true, isMoreFailed: false })
    const rows = await readPage(scope, cursor).catch(() => null)
    const current = feed(scope)
    if (current.status !== 'ready') return
    // A reload may have replaced the list: this page then no longer follows it.
    if (current.events.at(-1)?.id !== cursor) {
      set(scope, { ...current, isLoadingMore: false })
    } else if (rows === null) {
      set(scope, { ...current, isLoadingMore: false, isMoreFailed: true })
    } else {
      set(scope, {
        ...current,
        events: [...current.events, ...rows.slice(0, ACTIVITY_PAGE_SIZE)],
        hasMore: rows.length > ACTIVITY_PAGE_SIZE,
        isLoadingMore: false,
      })
    }
  }

  /** The newest event across the user's projects. A failure keeps what is there. */
  async function loadLatest(): Promise<void> {
    const request = ++latestRequest
    try {
      const { data, error } = await within(
        LIST_TIMEOUT_MS,
        supabase
          .from('card_events')
          .select(COLUMNS)
          .or(WITHOUT_REORDERS)
          .not('card_id', 'is', null)
          .order('id', { ascending: false })
          .limit(1)
          .overrideTypes<ActivityEvent[], { merge: false }>(),
      )
      if (error) return
      const [event] = data
      const names = event ? await readNames(event.project_id) : null
      if (request !== latestRequest) return
      latest.value = event && names ? { event, names } : null
    } catch {
      // The line is extra: Today says nothing about it.
    }
  }

  return { latest, feed, load, retry, loadMore, loadLatest }
})
