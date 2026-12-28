// Reads every row of a Supabase query, page by page, so a response cap never truncates silently.
// Each page has its own time limit, however many there are.
import { LIST_TIMEOUT_MS, within } from '@/lib/timeout'

/** PostgREST's default `max_rows`. */
export const PAGE_SIZE = 1000

/** Reads of the whole result before giving up on one that keeps changing. */
export const MAX_ATTEMPTS = 3

// PostgREST's 416: the offset is past the end, so rows have gone since the previous page.
const RANGE_NOT_SATISFIABLE = 'PGRST103'

interface Page<Row> {
  readonly data: readonly Row[] | null
  readonly error: Error | null
  readonly count: number | null
}

type FetchPage<Row> = (from: number, to: number) => PromiseLike<Page<Row>>

/** Null when the rows changed between pages, so this read may have missed some. */
async function readPages<Row extends { readonly id: string }>(
  fetchPage: FetchPage<Row>,
): Promise<Row[] | null> {
  const rows = new Map<string, Row>()
  let from = 0
  let total: number | null = null
  for (;;) {
    const { data, error, count } = await within(
      LIST_TIMEOUT_MS,
      fetchPage(from, from + PAGE_SIZE - 1),
    )
    if (error) {
      if (from > 0 && 'code' in error && error.code === RANGE_NOT_SATISFIABLE) return null
      throw error
    }
    if (!data) throw new Error('Query returned no data')
    if (from > 0 && count !== total) return null
    total = count
    for (const row of data) rows.set(row.id, row)
    from += data.length
    if (data.length === 0 || (count !== null && from >= count)) break
  }
  // Fewer distinct rows than counted: one moved across a page boundary and another was skipped.
  return total === null || rows.size === total ? [...rows.values()] : null
}

/**
 * `fetchPage` must select with `{ count: 'exact' }` and use a total order. The count, not the page
 * length, decides when to stop, so a server cap below `PAGE_SIZE` cannot cut the result short.
 *
 * Offset paging shifts when rows are inserted, deleted or moved between requests, so a read whose
 * count changed or does not add up starts over. A delete and an insert that cancel out in the
 * count between two pages can still go unnoticed; the next load corrects it.
 */
export async function fetchAllRows<Row extends { readonly id: string }>(
  fetchPage: FetchPage<Row>,
): Promise<Row[]> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const rows = await readPages(fetchPage)
    if (rows) return rows
  }
  throw new Error('Rows kept changing while they were read')
}
