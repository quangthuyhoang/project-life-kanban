// Auth store: Supabase session state, one-time init, and sign-in / sign-out actions.
import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import { isAuthRetryableFetchError, type Session } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'
import { callbackUrl } from '@/lib/redirect'
import { readStoredSession } from '@/lib/storedSession'

/** Result of an auth action; views show `error` instead of catching exceptions. */
export type AuthResult = { readonly ok: true } | { readonly ok: false; readonly error: string }

/** The live session's access token and whose it is, or why there is none. */
export type Credentials =
  | { readonly status: 'ok'; readonly token: string; readonly userId: string }
  | { readonly status: 'none' }
  | { readonly status: 'network' }

/** Outcome of a forced token refresh. */
export type RefreshResult =
  | { readonly status: 'ok'; readonly token: string }
  | { readonly status: 'invalid' }
  | { readonly status: 'network' }

type SessionResult = Awaited<ReturnType<typeof supabase.auth.getSession>>

const SESSION_WAIT_MS = 2500
const TIMED_OUT = Symbol('timed out')

const OK: AuthResult = { ok: true }

export const useAuthStore = defineStore('auth', () => {
  const session = shallowRef<Session | null>(null)
  const ready = ref(false)
  const user = computed(() => session.value?.user ?? null)
  const isSignedIn = computed(() => session.value !== null)

  function applyResult({ data, error }: SessionResult): void {
    session.value = error ? sessionAfterError(error) : data.session
  }

  /**
   * An expired access token plus a dead network makes getSession() retry refreshes for ~25 s, which
   * would leave a blank screen. So with a stored session, open with it right away when the browser
   * is offline, or after SESSION_WAIT_MS otherwise, and let the real result correct it later.
   */
  async function startWithStoredSession(
    pending: Promise<SessionResult>,
    stored: Session,
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const wait = new Promise<typeof TIMED_OUT>((resolve) => {
      if (navigator.onLine) timer = setTimeout(resolve, SESSION_WAIT_MS, TIMED_OUT)
      else resolve(TIMED_OUT)
    })
    const first = await Promise.race([pending, wait])
    clearTimeout(timer)
    if (first !== TIMED_OUT) {
      applyResult(first)
      return
    }
    // A cross-tab event during the wait is newer than what we read from storage.
    if (hasSeenAuthEvent) return
    session.value = stored
    pending
      .then((result) => {
        // A late retryable error changes nothing; the user may also have signed out meanwhile.
        const isDefinitive = !result.error || !isAuthRetryableFetchError(result.error)
        if (isDefinitive && !hasSeenAuthEvent && session.value === stored) applyResult(result)
      })
      .catch(() => undefined)
  }

  /**
   * With an expired access token and no network, getSession() returns a retryable error even
   * though supabase-js keeps the stored session. Keep the user signed in (the app opens offline);
   * any other error is a definitive auth failure, so they are signed out.
   */
  function sessionAfterError(error: unknown): Session | null {
    return isAuthRetryableFetchError(error) ? readStoredSession() : null
  }

  let hasSeenAuthEvent = false
  let initPromise: Promise<void> | null = null

  async function start(): Promise<void> {
    // Registered once; supabase-js emits SIGNED_IN, TOKEN_REFRESHED, SIGNED_OUT. INITIAL_SESSION
    // is skipped: it is null when the offline refresh fails, and getSession() below sets the start state.
    supabase.auth.onAuthStateChange((event, next) => {
      if (event === 'INITIAL_SESSION') return
      hasSeenAuthEvent = true
      session.value = next
    })
    const pending = supabase.auth.getSession()
    const stored = readStoredSession()
    if (stored === null) {
      // Never cut short: a first sign-in (PKCE code exchange) runs inside getSession().
      applyResult(await pending)
    } else {
      await startWithStoredSession(pending, stored)
    }
    ready.value = true
  }

  /** Idempotent: concurrent and repeated calls share one in-flight promise. */
  function init(): Promise<void> {
    initPromise ??= start()
    return initPromise
  }

  /**
   * Read from supabase-js (which refreshes an expired token), not from `session`: a cached value
   * could be stale, and another tab may have signed in before this one has heard of it.
   */
  async function getCredentials(): Promise<Credentials> {
    const { data, error } = await supabase.auth.getSession()
    if (error) return { status: isAuthRetryableFetchError(error) ? 'network' : 'none' }
    if (!data.session) return { status: 'none' }
    return { status: 'ok', token: data.session.access_token, userId: data.session.user.id }
  }

  /** Forces a refresh after a 401; 'network' means we could not tell, so the user stays signed in. */
  async function refreshAccessToken(): Promise<RefreshResult> {
    const { data, error } = await supabase.auth.refreshSession()
    if (error)
      return isAuthRetryableFetchError(error) ? { status: 'network' } : { status: 'invalid' }
    const token = data.session?.access_token
    return token ? { status: 'ok', token } : { status: 'invalid' }
  }

  async function signInWithGoogle(): Promise<AuthResult> {
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: callbackUrl() },
    })
    return error ? { ok: false, error: error.message } : OK
  }

  async function signInWithEmail(email: string): Promise<AuthResult> {
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: callbackUrl() },
    })
    return error ? { ok: false, error: error.message } : OK
  }

  async function signOut(): Promise<AuthResult> {
    // scope 'local' clears the session even offline; global sign-out keeps it on network errors.
    const { error } = await supabase.auth.signOut({ scope: 'local' })
    // The local session is cleared (SIGNED_OUT) even when the server-side revoke fails; that part
    // is best-effort, so only report an error if the user is still signed in.
    if (session.value === null) return OK
    return error ? { ok: false, error: error.message } : OK
  }

  return {
    session,
    user,
    ready,
    isSignedIn,
    getCredentials,
    refreshAccessToken,
    init,
    signInWithGoogle,
    signInWithEmail,
    signOut,
  }
})
