// Reads every row of a Supabase query, page by page, so a response cap never truncates silently.

/** PostgREST's default `max_rows`. */
export const PAGE_SIZE = 1000

interface Page<Row> {
  readonly data: readonly Row[] | null
  readonly error: Error | null
  readonly count: number | null
}

/**
 * `fetchPage` must select with `{ count: 'exact' }` and use a total order. The count, not the page
 * length, decides when to stop, so a server cap below `PAGE_SIZE` cannot cut the result short.
 */
export async function fetchAllRows<Row extends { readonly id: string }>(
  fetchPage: (from: number, to: number) => PromiseLike<Page<Row>>,
): Promise<Row[]> {
  // Keyed by id: a row inserted between two requests would otherwise show up twice.
  const rows = new Map<string, Row>()
  let from = 0
  for (;;) {
    const { data, error, count } = await fetchPage(from, from + PAGE_SIZE - 1)
    if (error) throw error
    if (!data) throw new Error('Query returned no data')
    for (const row of data) rows.set(row.id, row)
    from += data.length
    if (data.length === 0 || (count !== null && from >= count)) return [...rows.values()]
  }
}
