// Safe handling of the post-sign-in redirect path: validation plus sessionStorage round trip.
const STORAGE_KEY = 'auth.redirect'
export const DEFAULT_REDIRECT = '/today'

/** Narrows unknown input to an in-app path; rejects `//host`, `/\host`, schemes and control chars. */
export function toSafeRedirect(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return null
  // eslint-disable-next-line no-control-regex -- deliberately rejecting control characters
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return null
  return value
}

/** Remembers where to go after the OAuth / magic-link round trip (which leaves the app). */
export function saveRedirect(value: unknown): void {
  const safe = toSafeRedirect(value)
  try {
    if (safe) sessionStorage.setItem(STORAGE_KEY, safe)
    else sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // Storage can be unavailable (private mode); falling back to the default route is fine.
  }
}

/** Reads and clears the saved redirect, re-validating it because storage is untrusted. */
export function consumeRedirect(): string | null {
  try {
    const stored: unknown = sessionStorage.getItem(STORAGE_KEY)
    sessionStorage.removeItem(STORAGE_KEY)
    return toSafeRedirect(stored)
  } catch {
    return null
  }
}

/** The auth callback URL registered with Supabase, honouring the app's base path. */
export function callbackUrl(): string {
  return window.location.origin + import.meta.env.BASE_URL + 'auth/callback'
}
