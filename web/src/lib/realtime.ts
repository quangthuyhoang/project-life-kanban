// What every live channel shares: recycling a socket that may be dead, and letting a reload wait for
// channels that are reconnecting, so that it is made once, after nothing more can be missed.
import { supabase } from '@/lib/supabase'

/** A reload waits no longer than this for a channel to come back. */
export const LIVE_WAIT_MS = 3_000

let expected = 0
const waiters = new Set<() => void>()

function releaseIfLive(): void {
  if (expected > 0) return
  for (const release of waiters) release()
  waiters.clear()
}

export interface Reconnect {
  /** The channel is live again. True when a reload was waiting for it, and so covers it. */
  arrived: () => boolean
  /** The channel was given up on. */
  abandon: () => void
}

/** Call as a channel that used to work starts to reconnect. */
export function expectReconnect(): Reconnect {
  expected += 1
  let isOpen = true
  function close(): boolean {
    if (!isOpen) return false
    isOpen = false
    expected -= 1
    const wasAwaited = waiters.size > 0
    releaseIfLive()
    return wasAwaited
  }
  return { arrived: close, abandon: () => void close() }
}

/** Resolves once no channel is reconnecting, or after LIVE_WAIT_MS. */
export function whenLive(): Promise<void> {
  if (expected === 0) return Promise.resolve()
  return new Promise((resolve) => {
    const release = (): void => {
      clearTimeout(timer)
      waiters.delete(release)
      resolve()
    }
    const timer = setTimeout(release, LIVE_WAIT_MS)
    waiters.add(release)
  })
}

let recycling: Promise<void> | null = null

/**
 * Closes the socket, which may be dead after the network or a long sleep, once every channel on it
 * is being left. Resolves when a new channel can safely be made: joining while the old socket is
 * still closing would never connect.
 */
export function recycleSocket(): Promise<void> {
  recycling ??= new Promise<void>((resolve) => {
    // A task, not a microtask: every listener of the same browser event leaves its channel first.
    setTimeout(resolve)
  })
    .then(async () => {
      const isIdle = supabase
        .getChannels()
        .every((channel) => channel.state === 'leaving' || channel.state === 'closed')
      if (isIdle) await supabase.realtime.disconnect()
    })
    .catch(() => undefined)
    .finally(() => (recycling = null))
  return recycling
}
