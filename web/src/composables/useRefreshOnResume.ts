// Calls `refresh` when the page returns to the foreground, the connection comes back or the user's
// token is renewed, and tries a failed one again, until the scope is disposed. A screen can ask it
// to keep trying after that, and to say since when it has been failing.
import { onScopeDispose, readonly, ref, watch, type Ref } from 'vue'
import { whenLive } from '@/lib/realtime'
import { within } from '@/lib/timeout'
import { useAuthStore } from '@/stores/auth'

/** Waits before trying a failed refresh again; longer than postgrest-js's own retries (~7 s). */
export const RETRY_DELAYS_MS: readonly number[] = [10_000, 30_000]

/** A token renewal that takes longer than this is not waited for before loading. */
export const RENEWAL_WAIT_MS = 5_000

/** A renewed token starts a load at most this often; real ones are about an hour apart. */
export const TOKEN_LOAD_INTERVAL_MS = 60_000

/** Waits once the retries are used up, the last one repeating. */
export const BACKGROUND_DELAYS_MS: readonly number[] = [30_000, 60_000, 120_000, 240_000]

export interface Refreshing {
  /** Loads now, retrying like the other triggers. For the screen's own and live reloads. */
  reload: () => Promise<boolean>
  /** When the retries were last used up, until a load succeeds; null while all is well. */
  readonly gaveUpAt: Readonly<Ref<number | null>>
}

interface Options {
  /** Go on trying, further and further apart, after the retries. */
  readonly keepTrying?: boolean
}

/** `refresh` resolves to false when it could not get fresh data; it must not reject. */
export function useRefreshOnResume(
  refresh: () => Promise<boolean>,
  { keepTrying = false }: Options = {},
): Refreshing {
  const auth = useAuthStore()
  const gaveUpAt = ref<number | null>(null)
  let timer: number | undefined
  let isRetrying = false
  // Raised by every new trigger and on disposal, which abandons earlier ones and their retries.
  let latestRun = 0
  let lastTokenLoad = -Infinity

  function abandonRetries(): void {
    latestRun += 1
    isRetrying = false
    window.clearTimeout(timer)
  }

  /** The wait before the next try, or undefined to stop. */
  function delayAfter(retriesDone: number): number | undefined {
    const retry = RETRY_DELAYS_MS[retriesDone]
    if (retry !== undefined) return retry
    gaveUpAt.value ??= Date.now()
    if (!keepTrying) return undefined
    const later = retriesDone - RETRY_DELAYS_MS.length
    return BACKGROUND_DELAYS_MS[Math.min(later, BACKGROUND_DELAYS_MS.length - 1)]
  }

  function retryLater(retriesDone: number): void {
    const delay = delayAfter(retriesDone)
    isRetrying = delay !== undefined
    if (delay === undefined) return
    timer = window.setTimeout(() => {
      // Left to the next return to the foreground.
      if (document.hidden) isRetrying = false
      else attempt(retriesDone + 1).catch(() => undefined)
    }, delay)
  }

  async function attempt(retriesDone: number): Promise<void> {
    const run = latestRun
    const isFresh = await refresh()
    if (isFresh) gaveUpAt.value = null
    if (run !== latestRun) return
    if (isFresh) isRetrying = false
    else retryLater(retriesDone)
  }

  // Frequent reloads must not keep restarting the waits, or they would never be used up.
  async function reload(): Promise<boolean> {
    const run = latestRun
    const isFresh = await refresh()
    if (isFresh) {
      gaveUpAt.value = null
      if (run === latestRun) abandonRetries()
    } else if (run === latestRun && !isRetrying) {
      retryLater(0)
    }
    return isFresh
  }

  // A hidden page is left alone: it refreshes when it is shown again.
  async function refreshIfVisible(): Promise<void> {
    if (document.hidden) return
    abandonRetries()
    const run = latestRun
    const userId = auth.user?.id
    // Renews an expired token before loading. The load that the change of token starts supersedes
    // this one, so everything is not loaded twice.
    await within(RENEWAL_WAIT_MS, auth.getCredentials()).catch(() => undefined)
    // Live channels that are reconnecting: read once they hear changes again, not before as well.
    await whenLive()
    if (run !== latestRun || document.hidden || auth.user?.id !== userId) return
    await attempt(0)
  }

  function onTrigger(): void {
    refreshIfVisible().catch(() => undefined)
  }

  // Loads made while the token could not be renewed have failed, and no other event may follow.
  // Loading can itself renew the token (every token looks expired to a device clock an hour ahead),
  // so the interval is what stops one load from starting the next without end, whoever renewed it.
  function loadForNewToken(): void {
    if (document.hidden || performance.now() - lastTokenLoad < TOKEN_LOAD_INTERVAL_MS) return
    lastTokenLoad = performance.now()
    abandonRetries()
    attempt(0).catch(() => undefined)
  }

  // A change of user is not ours to handle: App.vue starts the screen afresh.
  watch(
    () => ({ userId: auth.user?.id, token: auth.session?.access_token }),
    (next, previous) => {
      if (next.userId === undefined || next.userId !== previous.userId) return
      if (next.token !== previous.token) loadForNewToken()
    },
  )

  document.addEventListener('visibilitychange', onTrigger)
  window.addEventListener('online', onTrigger)
  onScopeDispose(() => {
    abandonRetries()
    document.removeEventListener('visibilitychange', onTrigger)
    window.removeEventListener('online', onTrigger)
  })

  return { reload, gaveUpAt: readonly(gaveUpAt) }
}
