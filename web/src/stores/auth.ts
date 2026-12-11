// Auth store: Supabase session state, one-time init, and sign-in / sign-out actions.
import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import type { Session } from '@supabase/supabase-js'
import { supabase } from '@/lib/supabase'
import { callbackUrl } from '@/lib/redirect'

/** Result of an auth action; views show `error` instead of catching exceptions. */
export type AuthResult = { readonly ok: true } | { readonly ok: false; readonly error: string }

const OK: AuthResult = { ok: true }

export const useAuthStore = defineStore('auth', () => {
  const session = shallowRef<Session | null>(null)
  const ready = ref(false)
  const user = computed(() => session.value?.user ?? null)
  const isSignedIn = computed(() => session.value !== null)
  const accessToken = computed(() => session.value?.access_token ?? null)

  let initPromise: Promise<void> | null = null

  async function start(): Promise<void> {
    // Registered once; supabase-js emits INITIAL_SESSION, SIGNED_IN, TOKEN_REFRESHED, SIGNED_OUT.
    supabase.auth.onAuthStateChange((_event, next) => {
      session.value = next
    })
    const { data, error } = await supabase.auth.getSession()
    session.value = error ? null : data.session
    ready.value = true
  }

  /** Idempotent: concurrent and repeated calls share one in-flight promise. */
  function init(): Promise<void> {
    initPromise ??= start()
    return initPromise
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
    accessToken,
    init,
    signInWithGoogle,
    signInWithEmail,
    signOut,
  }
})
