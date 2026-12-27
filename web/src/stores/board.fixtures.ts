// Test fixtures for the board: row factories and a fake of the Supabase query builder.
import type { Card } from '@/api/types'
import type { BoardCard, BoardColumn, BoardProject } from '@/stores/board'

export const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
export const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222222'

export function makeProject(overrides: Partial<BoardProject> = {}): BoardProject {
  return {
    id: PROJECT_ID,
    name: 'House',
    color: '#6366f1',
    icon: null,
    archived_at: null,
    is_private_inbox: false,
    ...overrides,
  }
}

export function makeColumn(
  overrides: Partial<BoardColumn & { project_id: string }> = {},
): BoardColumn & { project_id: string } {
  return {
    id: 'todo',
    project_id: PROJECT_ID,
    name: 'To do',
    category: 'todo',
    position: 1,
    ...overrides,
  }
}

export function makeCard(
  overrides: Partial<BoardCard & { project_id: string }> = {},
): BoardCard & { project_id: string } {
  return {
    id: 'c1',
    project_id: PROJECT_ID,
    column_id: 'todo',
    title: 'Fix the gate',
    position: 1,
    priority: 0,
    due_at: null,
    critical: false,
    critical_reason: null,
    completed_at: null,
    version: 1,
    ...overrides,
  }
}

export const CARD_ID = '33333333-3333-4333-8333-333333333333'

/** A card with every column, as the API returns it and a `select('*')` reads it. */
export function makeFullCard(overrides: Partial<Card> = {}): Card {
  return {
    ...makeCard({ id: CARD_ID }),
    body_md: '',
    start_at: null,
    assignee_id: null,
    source: 'manual',
    external_ref: null,
    external_url: null,
    created_by: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  }
}

export function makeMember(userId: string, name: string, role = 'owner') {
  return { project_id: PROJECT_ID, user_id: userId, role, profiles: { display_name: name } }
}

export interface FakeRequest {
  readonly table: string
  columns: string
  readonly filters: Record<string, unknown>
  readonly order: string[]
  /** `lte` filters, as column and upper bound. */
  readonly upTo: Record<string, string>
  /** `lt` filters on numbers. */
  readonly below: Record<string, number>
  /** `or` and `not` filters, kept as written: the fake does not apply them. */
  readonly other: string[]
  limit: number | null
  /** By `id`, newest first. */
  isDescending: boolean
  range: readonly [number, number] | null
  isSingle: boolean
}

export interface FakeResponse {
  data: unknown
  error: Error | null
  count: number | null
}

/** An in-memory `supabase.from`. Set `intercept` to delay or fail particular requests. */
export function createFakeDb() {
  const tables: Record<string, Record<string, unknown>[]> = {}
  const requests: FakeRequest[] = []
  const db = {
    tables,
    requests,
    maxRows: 1000,
    intercept: null as ((request: FakeRequest) => Promise<FakeResponse> | null) | null,
    reset(): void {
      for (const name of Object.keys(tables)) delete tables[name]
      requests.length = 0
      db.maxRows = 1000
      db.intercept = null
    },
    answer(request: FakeRequest): FakeResponse {
      const rows = (tables[request.table] ?? []).filter(
        (row) =>
          Object.entries(request.filters).every(([column, value]) => row[column] === value) &&
          Object.entries(request.upTo).every(([column, bound]) => String(row[column]) <= bound) &&
          Object.entries(request.below).every(([column, bound]) => Number(row[column]) < bound),
      )
      if (request.isDescending) rows.sort((a, b) => Number(b.id) - Number(a.id))
      if (request.isSingle) return { data: rows[0] ?? null, error: null, count: null }
      const [from, to] = request.range ?? [0, (request.limit ?? rows.length + 1) - 1]
      const page = rows.slice(from, Math.min(to + 1, from + db.maxRows))
      return { data: page, error: null, count: rows.length }
    },
    from(table: string) {
      const request: FakeRequest = {
        table,
        columns: '',
        filters: {},
        order: [],
        upTo: {},
        below: {},
        other: [],
        limit: null,
        isDescending: false,
        range: null,
        isSingle: false,
      }
      const builder = {
        select(columns: string) {
          request.columns = columns
          return builder
        },
        eq(column: string, value: unknown) {
          request.filters[column] = value
          return builder
        },
        lte(column: string, bound: string) {
          request.upTo[column] = bound
          return builder
        },
        is() {
          return builder
        },
        order(column: string, options?: { ascending?: boolean }) {
          request.order.push(column)
          if (options?.ascending === false) request.isDescending = true
          return builder
        },
        lt(column: string, bound: number) {
          request.below[column] = bound
          return builder
        },
        or(filters: string) {
          request.other.push(filters)
          return builder
        },
        not(column: string, operator: string, value: unknown) {
          request.other.push(`${column} not ${operator} ${String(value)}`)
          return builder
        },
        limit(count: number) {
          request.limit = count
          return builder
        },
        overrideTypes() {
          return builder
        },
        range(from: number, to: number) {
          request.range = [from, to]
          return builder
        },
        maybeSingle() {
          request.isSingle = true
          return builder
        },
        then(resolve: (value: FakeResponse) => unknown, reject: (reason: unknown) => unknown) {
          requests.push(request)
          const response = db.intercept?.(request) ?? Promise.resolve(db.answer(request))
          return response.then(resolve, reject)
        },
      }
      return builder
    },
  }
  return db
}
