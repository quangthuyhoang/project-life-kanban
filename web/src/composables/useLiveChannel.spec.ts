// Tests for useLiveChannel: when a channel is opened, left and opened again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope, type Ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import type { Session } from '@supabase/supabase-js'

const rt = await vi.hoisted(async () =>
  (await import('@/lib/realtime.fixtures')).createFakeRealtime(),
)
vi.mock('@/lib/supabase', () => ({ supabase: rt }))

import { HIDDEN_LIMIT_MS, REOPEN_DELAY_MS, useLiveChannel } from '@/composables/useLiveChannel'
import { whenLive } from '@/lib/realtime'
import { useAuthStore } from '@/stores/auth'

const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const sessionOf = (userId: string): Session =>
  ({ access_token: 't', user: { id: userId } }) as Session

let scope: EffectScope
let key: Ref<string | null>
let onLive = vi.fn()
let onLeft = vi.fn()
const heard: unknown[] = []

function start(): void {
  scope = effectScope()
  scope.run(() =>
    useLiveChannel({
      key: () => key.value,
      bindings: (name) => [
        {
          table: 'cards',
          event: '*',
          filter: `project_id=eq.${name}`,
          on: (c) => heard.push(c),
        },
      ],
      onLive,
      onLeft,
    }),
  )
}

async function setHidden(isHidden: boolean): Promise<void> {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(isHidden)
  document.dispatchEvent(new Event('visibilitychange'))
  await pass()
}

async function online(): Promise<void> {
  window.dispatchEvent(new Event('online'))
  await pass(1)
}

async function setUser(userId: string | null): Promise<void> {
  useAuthStore().session = userId === null ? null : sessionOf(userId)
  await pass()
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  setActivePinia(createPinia())
  rt.reset()
  heard.length = 0
  key = ref('p1')
  onLive = vi.fn()
  onLeft = vi.fn()
  await setUser('u1')
})
afterEach(() => {
  scope.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useLiveChannel', () => {
  it('joins one channel, with the user’s token set first', async () => {
    const order: string[] = []
    rt.realtime.setAuth.mockImplementationOnce(async () => void order.push('auth'))
    start()
    await pass()
    expect([...order, ...rt.log.map((line) => line.split(' ')[0])]).toEqual(['auth', 'join'])
    expect(rt.only().bindings[0]?.filter.filter).toBe('project_id=eq.p1')
  })

  it('leaves the channel when the scope is disposed, and hears nothing after', async () => {
    start()
    await pass()
    const channel = rt.only()
    scope.stop()
    expect(rt.open()).toEqual([])
    channel.emit('cards', 'INSERT', { project_id: 'p1' })
    channel.system()
    expect(heard).toEqual([])
    expect(onLive).not.toHaveBeenCalled()
  })

  it('never joins if it was disposed while the token was being set', async () => {
    start()
    scope.stop()
    await pass()
    expect(rt.all).toEqual([])
  })

  it('keeps a single channel through quick changes of key', async () => {
    start()
    key.value = 'p2'
    await pass()
    key.value = 'p3'
    key.value = 'p4'
    await pass()
    expect(rt.only().bindings[0]?.filter.filter).toBe('project_id=eq.p4')
    key.value = null
    await pass()
    expect(rt.open()).toEqual([])
    expect(onLeft).toHaveBeenCalled()
  })

  it('never reuses a topic, which would hand back the channel being left', async () => {
    start()
    await pass()
    key.value = 'p2'
    await pass()
    key.value = 'p1'
    await pass()
    expect(new Set(rt.all.map((channel) => channel.topic)).size).toBe(3)
  })

  it('leaves on sign-out, and joins afresh for another user', async () => {
    start()
    await pass()
    const first = rt.only()
    await setUser('u2')
    expect(rt.only()).not.toBe(first)
    await setUser(null)
    expect(rt.open()).toEqual([])
  })

  it('keeps the channel through a short time hidden', async () => {
    start()
    await pass()
    const channel = rt.only()
    await setHidden(true)
    await pass(HIDDEN_LIMIT_MS - 1000)
    await setHidden(false)
    expect(rt.only()).toBe(channel)
  })

  it('leaves it after a long time hidden, and joins once on return', async () => {
    start()
    await pass()
    await setHidden(true)
    await pass(HIDDEN_LIMIT_MS)
    expect(rt.open()).toEqual([])
    await setHidden(false)
    await pass(1)
    expect(rt.open()).toHaveLength(1)
    expect(rt.realtime.disconnect).toHaveBeenCalled()
  })

  it('replaces it on return even when a suspended page ran no timer', async () => {
    start()
    await pass()
    const channel = rt.only()
    await setHidden(true)
    vi.setSystemTime(Date.now() + HIDDEN_LIMIT_MS)
    await setHidden(false)
    await pass(1)
    expect(rt.only()).not.toBe(channel)
  })

  it('joins afresh on a new socket when the connection returns, however often it is told', async () => {
    start()
    await pass()
    const channel = rt.only()
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('online'))
    await online()
    expect(rt.only()).not.toBe(channel)
    expect(rt.log.indexOf('disconnect')).toBeLessThan(rt.log.lastIndexOf(`join ${rt.only().topic}`))
  })

  it('does not join in a hidden page when the connection returns, but on return', async () => {
    start()
    await pass()
    await setHidden(true)
    await online()
    expect(rt.open()).toEqual([])
    await setHidden(false)
    await pass(1)
    expect(rt.open()).toHaveLength(1)
  })

  it('reports each join once: not again for the message a renewed token brings', async () => {
    start()
    await pass()
    const channel = rt.only()
    channel.join()
    expect(onLive).toHaveBeenCalledTimes(1)
    channel.system()
    expect(onLive).toHaveBeenCalledTimes(1)
    // A rejoin after a dropped connection.
    channel.join()
    expect(onLive).toHaveBeenCalledTimes(2)
  })

  it('does not report a join the database is not streaming to', async () => {
    start()
    await pass()
    rt.only().joinWithoutDatabase()
    expect(onLive).not.toHaveBeenCalled()
  })

  it('covers a waiting reload instead of asking for a second one', async () => {
    start()
    await pass()
    rt.only().join()
    onLive.mockClear()
    await online()
    let isDone = false
    void whenLive().then(() => (isDone = true))
    await pass(1)
    expect(isDone).toBe(false)
    rt.only().join()
    await pass()
    expect(isDone).toBe(true)
    expect(onLive).not.toHaveBeenCalled()
  })

  it('keeps a reload waiting while one reconnect gives way to another', async () => {
    start()
    await pass()
    rt.only().join()
    await online()
    let isDone = false
    void whenLive().then(() => (isDone = true))
    await pass(1)
    await online()
    expect(isDone).toBe(false)
  })

  it('joins again, after a pause, a channel the server closed', async () => {
    start()
    await pass()
    const channel = rt.only()
    channel.join()
    channel.serverClose()
    await pass(REOPEN_DELAY_MS - 1)
    expect(rt.open()).toEqual([])
    await pass(1)
    expect(rt.only()).not.toBe(channel)
  })

  it('stops listening to the page once disposed', async () => {
    start()
    await pass()
    scope.stop()
    await online()
    await setHidden(false)
    expect(rt.open()).toEqual([])
  })

  it('is silent when Realtime cannot be used', async () => {
    rt.channel.mockImplementationOnce(() => {
      throw new Error('no WebSocket')
    })
    start()
    await pass()
    expect(rt.open()).toEqual([])
  })
})
