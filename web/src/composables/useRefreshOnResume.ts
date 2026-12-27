// Calls `refresh` when the page returns to the foreground, the connection comes back or the user's
// token is renewed, and tries a failed one again, until the scope is disposed.
import { onScopeDispose, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'

/** Waits before trying a failed refresh again; longer than postgrest-js's own retries (~7 s). */
export const RETRY_DELAYS_MS: readonly number[] = [10_000, 30_000]

/** `refresh` resolves to false when it could not get fresh data; it must not reject. */
export function useRefreshOnResume(refresh: () => Promise<boolean>): void {
  const auth = useAuthStore()
  let timer: number | undefined
  // Raised by every new trigger and on disposal, which abandons earlier ones and their retries.
  let latestRun = 0

  function abandonRetries(): void {
    latestRun += 1
    window.clearTimeout(timer)
  }

  async function attempt(retriesDone: number): Promise<void> {
    const run = latestRun
    const isFresh = await refresh()
    const delay = RETRY_DELAYS_MS[retriesDone]
    if (isFresh || delay === undefined || run !== latestRun) return
    timer = window.setTimeout(() => {
      if (!document.hidden) attempt(retriesDone + 1).catch(() => undefined)
    }, delay)
  }

  // A hidden page is left alone: it refreshes when it is shown again.
  async function refreshIfVisible(): Promise<void> {
    if (document.hidden) return
    abandonRetries()
    const run = latestRun
    const userId = auth.user?.id
    // Renews an expired token before loading. The change of token that causes is a new trigger,
    // which supersedes this one, so everything is not loaded twice.
    await auth.getCredentials().catch(() => undefined)
    if (run !== latestRun || document.hidden || auth.user?.id !== userId) return
    await attempt(0)
  }

  function onTrigger(): void {
    refreshIfVisible().catch(() => undefined)
  }

  // Loads made while the token could not be renewed have failed, and no other event may follow.
  // A change of user is not ours to handle: App.vue starts the screen afresh.
  watch(
    () => ({ userId: auth.user?.id, token: auth.session?.access_token }),
    (next, previous) => {
      if (next.userId === undefined || next.userId !== previous.userId) return
      if (next.token !== previous.token) onTrigger()
    },
  )

  document.addEventListener('visibilitychange', onTrigger)
  window.addEventListener('online', onTrigger)
  onScopeDispose(() => {
    abandonRetries()
    document.removeEventListener('visibilitychange', onTrigger)
    window.removeEventListener('online', onTrigger)
  })
}
