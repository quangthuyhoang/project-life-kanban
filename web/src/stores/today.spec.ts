// Tests for the Today store: the RPC call, keeping the list on failure and response ordering.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ supabase: { rpc } }))

import { useTodayStore } from '@/stores/today'

type Response = { data: { card_id: string }[] | null; error: { message: string } | null }

const ok = (...ids: string[]): Response => ({
  data: ids.map((id) => ({ card_id: id })),
  error: null,
})
const FAILED: Response = { data: null, error: { message: 'boom' } }

/** The next request stays open until the returned function answers it. */
function holdNextRequest(): (response: Response) => void {
  let answer: (response: Response) => void = () => undefined
  rpc.mockReturnValueOnce(new Promise<Response>((resolve) => (answer = resolve)))
  return (response) => answer(response)
}

function shownIds(store: ReturnType<typeof useTodayStore>): string[] {
  return store.state.status === 'ready' ? store.state.data.map((item) => item.card_id) : []
}

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
})

describe('today store', () => {
  it('calls today_candidates as a GET without a day and keeps the returned order', async () => {
    rpc.mockResolvedValue(ok('b', 'c', 'a'))
    const store = useTodayStore()
    await store.load()
    // A GET is what postgrest-js retries when the connection drops.
    expect(rpc.mock.calls).toEqual([['today_candidates', undefined, { get: true }]])
    expect(shownIds(store)).toEqual(['b', 'c', 'a'])
  })

  it('reports an error when the first load is rejected outright', async () => {
    rpc.mockRejectedValue(new Error('network'))
    const store = useTodayStore()
    await store.load()
    expect(store.state.status).toBe('error')
  })

  it('keeps the list on screen when a refresh fails', async () => {
    rpc.mockResolvedValueOnce(ok('a')).mockResolvedValueOnce(FAILED)
    const store = useTodayStore()
    await store.load()
    await store.load()
    expect(shownIds(store)).toEqual(['a'])
  })

  it('ignores an older response that arrives after a newer one', async () => {
    const answerOld = holdNextRequest()
    rpc.mockResolvedValueOnce(ok('new'))
    const store = useTodayStore()
    const old = store.load()
    await store.load()
    answerOld(ok('old'))
    await old
    expect(shownIds(store)).toEqual(['new'])
  })

  it('ignores an older failure while a newer request is still pending', async () => {
    const answerOld = holdNextRequest()
    const answerNew = holdNextRequest()
    const store = useTodayStore()
    const old = store.load()
    const newer = store.load()
    answerOld(FAILED)
    await old
    expect(store.state.status).toBe('loading')
    answerNew(ok('a'))
    await newer
    expect(shownIds(store)).toEqual(['a'])
  })

  it('stays in the error state during a silent refresh, and shows loading on retry', async () => {
    rpc.mockResolvedValueOnce(FAILED)
    const store = useTodayStore()
    await store.load()

    const answerRefresh = holdNextRequest()
    const refresh = store.load()
    expect(store.state.status).toBe('error')
    answerRefresh(FAILED)
    await refresh

    const answerRetry = holdNextRequest()
    const retry = store.retry()
    expect(store.state.status).toBe('loading')
    answerRetry(ok('a'))
    await retry
    expect(shownIds(store)).toEqual(['a'])
  })
})
