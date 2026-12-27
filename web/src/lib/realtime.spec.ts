// Tests for what live channels share: waiting for them to reconnect, and recycling the socket.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const rt = await vi.hoisted(async () =>
  (await import('@/lib/realtime.fixtures')).createFakeRealtime(),
)
vi.mock('@/lib/supabase', () => ({ supabase: rt }))

import { expectReconnect, LIVE_WAIT_MS, recycleSocket, whenLive } from '@/lib/realtime'

const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  rt.reset()
})
afterEach(() => {
  vi.useRealTimers()
})

function wait(): () => boolean {
  let isDone = false
  void whenLive().then(() => (isDone = true))
  return () => isDone
}

describe('whenLive', () => {
  it('resolves at once when nothing is reconnecting', async () => {
    const done = wait()
    await Promise.resolve()
    await Promise.resolve()
    expect(done()).toBe(true)
  })

  it('resolves when the reconnecting channel arrives, and says a reload was waiting', async () => {
    const reconnect = expectReconnect()
    const done = wait()
    await pass(10)
    expect(done()).toBe(false)
    expect(reconnect.arrived()).toBe(true)
    await pass()
    expect(done()).toBe(true)
  })

  it('waits for every channel', async () => {
    const [first, second] = [expectReconnect(), expectReconnect()]
    const done = wait()
    await pass(10)
    first.arrived()
    await pass()
    expect(done()).toBe(false)
    second.arrived()
    await pass()
    expect(done()).toBe(true)
  })

  it('gives up after a while, and then no reload counts as waiting', async () => {
    const reconnect = expectReconnect()
    const done = wait()
    await pass(LIVE_WAIT_MS + 1)
    expect(done()).toBe(true)
    expect(reconnect.arrived()).toBe(false)
  })
})

describe('recycleSocket', () => {
  it('disconnects once, when every channel is being left', async () => {
    const channel = rt.channel('a')
    channel.subscribe(() => undefined)
    const both = [recycleSocket(), recycleSocket()]
    await rt.removeChannel(channel)
    await pass()
    await Promise.all(both)
    expect(rt.realtime.disconnect).toHaveBeenCalledTimes(1)
  })

  it('leaves the socket alone while another channel is on it', async () => {
    rt.channel('a').subscribe(() => undefined)
    const done = recycleSocket()
    await pass()
    await done
    expect(rt.realtime.disconnect).not.toHaveBeenCalled()
  })
})
