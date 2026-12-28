// Tests for fetchAllRows: paging over a table that changes between requests.
import { describe, expect, it, vi } from 'vitest'
import { fetchAllRows, MAX_ATTEMPTS } from '@/lib/fetchAllRows'
import { LIST_TIMEOUT_MS } from '@/lib/timeout'

interface Row {
  readonly id: string
}

// Smaller than PAGE_SIZE, so a few rows are enough for several pages.
const SERVER_CAP = 2

/** An ordered table. `change` runs after each page is read, as a concurrent writer would. */
function makeTable(ids: string, change: (ids: string[], page: number) => void = () => undefined) {
  const rows = [...ids]
  let pages = 0
  async function fetchPage(from: number) {
    pages += 1
    if (from > rows.length) {
      const error = Object.assign(new Error('out of range'), { code: 'PGRST103' })
      return { data: null, error, count: null }
    }
    const data: Row[] = rows.slice(from, from + SERVER_CAP).map((id) => ({ id }))
    const count = rows.length
    change(rows, pages)
    return { data, error: null, count }
  }
  return { fetchPage, pages: () => pages }
}

async function readIds(table: ReturnType<typeof makeTable>): Promise<string> {
  const rows = await fetchAllRows(table.fetchPage)
  return rows.map((row) => row.id).join('')
}

function afterFirstPage(change: (ids: string[]) => void) {
  return (ids: string[], page: number): void => {
    if (page === 1) change(ids)
  }
}

describe('fetchAllRows', () => {
  it('reads a still table once', async () => {
    const table = makeTable('abcd')
    expect(await readIds(table)).toBe('abcd')
    expect(table.pages()).toBe(2)
  })

  it.each([
    ['a row is deleted', (ids: string[]) => ids.shift(), 'bcd'],
    [
      'a row moves up past the page boundary',
      (ids: string[]) => ids.unshift(...ids.splice(3)),
      'dabc',
    ],
    [
      'a row moves down past the page boundary',
      (ids: string[]) => ids.push(...ids.splice(0, 1)),
      'bcda',
    ],
    ['a row is inserted', (ids: string[]) => ids.unshift('e'), 'eabcd'],
    ['the total shrinks past the next offset', (ids: string[]) => ids.splice(0, 3), 'd'],
  ])('starts over when %s between pages', async (_case, change, expected) => {
    const table = makeTable('abcd', afterFirstPage(change))
    expect(await readIds(table)).toBe(expected)
  })

  it('gives up when the rows never stop changing', async () => {
    const table = makeTable('abcd', (ids, page) => {
      ids.push(`x${page}`)
    })
    await expect(fetchAllRows(table.fetchPage)).rejects.toThrow('kept changing')
    // Each attempt stops at its second page, where the count no longer matches.
    expect(table.pages()).toBe(MAX_ATTEMPTS * 2)
  })

  it('throws a query error without retrying', async () => {
    let calls = 0
    const failing = async () => {
      calls += 1
      return { data: null, error: new Error('boom'), count: null }
    }
    await expect(fetchAllRows(failing)).rejects.toThrow('boom')
    expect(calls).toBe(1)
  })
})

describe('fetchAllRows time limit', () => {
  it('is per page: many slow pages still arrive', async () => {
    vi.useFakeTimers()
    const table = makeTable('abcdef')
    const slowPage = async (from: number) => {
      await new Promise((resolve) => setTimeout(resolve, LIST_TIMEOUT_MS - 1))
      return table.fetchPage(from)
    }
    const rows = fetchAllRows(slowPage)
    await vi.advanceTimersByTimeAsync(3 * LIST_TIMEOUT_MS)
    expect((await rows).map((row) => row.id).join('')).toBe('abcdef')
    vi.useRealTimers()
  })

  it('fails when a later page is never answered', async () => {
    vi.useFakeTimers()
    const table = makeTable('abcdef')
    const rows = fetchAllRows((from) =>
      from === 0 ? table.fetchPage(from) : new Promise<never>(() => undefined),
    )
    const failed = expect(rows).rejects.toThrow('Timed out')
    await vi.advanceTimersByTimeAsync(LIST_TIMEOUT_MS)
    await failed
    vi.useRealTimers()
  })
})
