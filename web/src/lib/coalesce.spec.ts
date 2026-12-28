// Tests for coalesce: bursts become one run, with at most one more queued and a gap between starts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { coalesce, MIN_GAP_MS, RUN_LIMIT_MS } from '@/lib/coalesce'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

describe('coalesce', () => {
  it('runs a burst of requests once', async () => {
    const run = vi.fn(async () => undefined)
    const grouped = coalesce(run)
    for (let i = 0; i < 50; i++) grouped.request()
    await pass(MIN_GAP_MS * 3)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('keeps one run in flight and one queued, however many are asked for', async () => {
    const releases: (() => void)[] = []
    const run = vi.fn(() => new Promise<void>((resolve) => releases.push(resolve)))
    const grouped = coalesce(run)
    grouped.request()
    await pass(MIN_GAP_MS)
    for (let i = 0; i < 20; i++) grouped.request()
    await pass(MIN_GAP_MS * 10)
    expect(run).toHaveBeenCalledTimes(1)
    releases[0]?.()
    await pass(MIN_GAP_MS)
    expect(run).toHaveBeenCalledTimes(2)
    releases[1]?.()
    await pass(MIN_GAP_MS * 3)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('leaves a gap between the starts of two runs', async () => {
    const starts: number[] = []
    const grouped = coalesce(async () => void starts.push(performance.now()))
    for (let i = 0; i < 30; i++) {
      grouped.request()
      await pass(100)
    }
    const gaps = starts.slice(1).map((start, i) => start - (starts[i] ?? 0))
    expect(starts.length).toBeGreaterThan(2)
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(MIN_GAP_MS)
  })

  it('drops what is queued when cancelled', async () => {
    const run = vi.fn(async () => undefined)
    const grouped = coalesce(run)
    grouped.request()
    grouped.cancel()
    await pass(MIN_GAP_MS * 3)
    expect(run).not.toHaveBeenCalled()
  })

  it('goes on after a run that failed', async () => {
    const run = vi.fn(async () => Promise.reject(new Error('down')))
    const grouped = coalesce(run)
    grouped.request()
    await pass(MIN_GAP_MS)
    grouped.request()
    await pass(MIN_GAP_MS)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('is not blocked for good by a run that never ends', async () => {
    const run = vi.fn(() => new Promise<void>(() => undefined))
    const grouped = coalesce(run)
    grouped.request()
    await pass(MIN_GAP_MS)
    grouped.request()
    await pass(RUN_LIMIT_MS)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('runs again after a cancel, however long the run before takes', async () => {
    const releases: (() => void)[] = []
    const run = vi.fn(() => new Promise<void>((resolve) => releases.push(resolve)))
    const grouped = coalesce(run)
    grouped.request()
    await pass(MIN_GAP_MS)
    grouped.cancel()
    grouped.request()
    await pass(MIN_GAP_MS)
    expect(run).toHaveBeenCalledTimes(2)

    // The end of the abandoned run must not let a third start beside the second.
    releases[0]?.()
    await pass(1)
    grouped.request()
    await pass(MIN_GAP_MS * 3)
    expect(run).toHaveBeenCalledTimes(2)
  })
})
