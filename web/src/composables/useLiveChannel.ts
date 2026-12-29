// One Realtime channel for as long as a screen needs it: opened for a key, left when the key or the
// user changes, the page stays hidden or the scope is disposed, and opened afresh when the network
// or the page comes back. Without Realtime nothing happens and nothing is said.
import { onScopeDispose, watch } from 'vue'
import { expectReconnect, recycleSocket, type Reconnect } from '@/lib/realtime'
import { parseChange, type RowChange } from '@/lib/realtimeEvents'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'

/**
 * A page hidden this long leaves its channel: a phone suspends the socket anyway, and an idle tab
 * should not hold one of the project's connections. Coming back reads everything once.
 */
export const HIDDEN_LIMIT_MS = 60_000

/** Before opening again a channel that the server closed. */
export const REOPEN_DELAY_MS = 10_000

export interface Binding {
  readonly table: string
  /** A DELETE carries at most the primary key, so a filter on anything else never matches one. */
  readonly event: '*' | 'UPDATE' | 'DELETE'
  readonly filter?: string
  /** Null when the event can't be trusted: read again. */
  readonly on: (change: RowChange | null) => void
}

interface Options {
  /** What the channel is about; null for no channel. */
  readonly key: () => string | null
  readonly bindings: (key: string, userId: string) => readonly Binding[]
  /** The channel has (re)joined: whatever changed before now was not heard. */
  readonly onLive: () => void
  /** The channel was left: drop what was gathered from it. */
  readonly onLeft?: () => void
}

let topics = 0

export function useLiveChannel({ key, bindings, onLive, onLeft }: Options): void {
  const auth = useAuthStore()
  let channel: ReturnType<typeof supabase.channel> | null = null
  // Raised on every open and close, so that a slow one can tell it has been overtaken.
  let generation = 0
  let reconnect: Reconnect | null = null
  let hasBeenLive = false
  let hiddenSince: number | null = null
  let dropTimer: ReturnType<typeof setTimeout> | undefined
  let reopenTimer: ReturnType<typeof setTimeout> | undefined

  function leave(): void {
    generation += 1
    clearTimeout(reopenTimer)
    const old = channel
    channel = null
    if (!old) return
    onLeft?.()
    supabase.removeChannel(old).catch(() => undefined)
  }

  function close(): void {
    leave()
    reconnect?.abandon()
    reconnect = null
  }

  function live(): void {
    hasBeenLive = true
    const wasAwaited = reconnect?.arrived() ?? false
    reconnect = null
    if (!wasAwaited) onLive()
  }

  async function join(run: number, name: string, userId: string): Promise<void> {
    // Joining without the user's token would subscribe as nobody.
    await supabase.realtime.setAuth()
    if (run !== generation) return
    topics += 1
    const next = supabase.channel(`live:${topics}`)
    for (const { table, event, filter, on } of bindings(name, userId)) {
      next.on(
        'postgres_changes',
        // The overloads want one literal event each; the three are handled alike.
        { event: event as '*', schema: 'public', table, ...(filter !== undefined && { filter }) },
        (payload) => {
          if (run === generation) on(parseChange(payload))
        },
      )
    }
    // The server says the database is streaming after every join, and also after a renewed token,
    // which interrupts nothing: only the first one after a join counts.
    let isJoining = false
    next.on('system', {}, (payload: unknown) => {
      if (run !== generation || typeof payload !== 'object' || payload === null) return
      if (!('extension' in payload) || payload.extension !== 'postgres_changes') return
      if (!('status' in payload) || payload.status !== 'ok' || !isJoining) return
      isJoining = false
      live()
    })
    channel = next
    next.subscribe((status) => {
      if (run !== generation) return
      if (status === 'SUBSCRIBED') isJoining = true
      // Errors and time-outs are rejoined by the client itself; a closed channel is not.
      if (status !== 'CLOSED') return
      close()
      reopenTimer = setTimeout(open, REOPEN_DELAY_MS)
    })
  }

  function open(after: Promise<void> = Promise.resolve()): void {
    leave()
    const name = key()
    const userId = auth.user?.id
    const earlier = reconnect
    const isWanted = name !== null && userId !== undefined
    // Expected before the earlier one is given up, or a waiting reload would be let go between.
    reconnect = isWanted && hasBeenLive ? expectReconnect() : null
    earlier?.abandon()
    if (name === null || userId === undefined) return
    const run = generation
    after
      .then(() => (run === generation ? join(run, name, userId) : undefined))
      // Realtime is a convenience: the app works without it.
      .catch(() => undefined)
  }

  /** Leaves the channel and whatever socket it was on, then joins afresh. */
  function restart(): void {
    // A hidden page joins when it is shown again.
    if (document.hidden) return close()
    leave()
    open(recycleSocket())
  }

  function onVisibility(): void {
    clearTimeout(dropTimer)
    if (document.hidden) {
      hiddenSince = Date.now()
      dropTimer = setTimeout(close, HIDDEN_LIMIT_MS)
      return
    }
    // The clock, not the timer: a suspended page runs no timers.
    const wasLong = hiddenSince !== null && Date.now() - hiddenSince >= HIDDEN_LIMIT_MS
    hiddenSince = null
    if (wasLong || channel === null) restart()
  }

  watch(
    () => [key(), auth.user?.id] as const,
    ([name, userId], previous) => {
      if (previous && previous[0] === name && previous[1] === userId) return
      open()
    },
    { immediate: true },
  )
  // A screen calls this before useRefreshOnResume: these listeners have to run first, so that the
  // reload the same event starts knows a channel is reconnecting.
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('online', restart)
  onScopeDispose(() => {
    clearTimeout(dropTimer)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('online', restart)
    close()
  })
}
