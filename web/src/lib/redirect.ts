// Safe handling of the post-sign-in redirect path: validation plus sessionStorage round trip.
const STORAGE_KEY = 'auth.redirect'
const MAX_AGE_MS = 15 * 60 * 1000
export const DEFAULT_REDIRECT = '/today'

/** Narrows unknown input to an in-app path; rejects `//host`, `/\host`, schemes and control chars. */
export function toSafeRedirect(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return null
  // eslint-disable-next-line no-control-regex -- deliberately rejecting control characters
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return null
  return value
}

/**
 * Remembers where to go after the OAuth / magic-link round trip (which leaves the app).
 * localStorage, not sessionStorage: a magic link often opens in a new tab, which has no
 * sessionStorage. The saved-at timestamp keeps a stale value from hijacking a later sign-in.
 */
export function saveRedirect(value: unknown, now: number = Date.now()): void {
  const safe = toSafeRedirect(value)
  try {
    if (safe) localStorage.setItem(STORAGE_KEY, JSON.stringify({ path: safe, savedAt: now }))
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Storage can be unavailable (private mode); falling back to the default route is fine.
  }
}

function parseStored(raw: string | null, now: number): string | null {
  if (raw === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const path: unknown = Reflect.get(parsed, 'path')
  const savedAt: unknown = Reflect.get(parsed, 'savedAt')
  if (typeof savedAt !== 'number' || now - savedAt > MAX_AGE_MS || now < savedAt) return null
  return toSafeRedirect(path)
}

/** Reads and clears the saved redirect, re-validating it because storage is untrusted. */
export function consumeRedirect(now: number = Date.now()): string | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    localStorage.removeItem(STORAGE_KEY)
    return parseStored(raw, now)
  } catch {
    return null
  }
}

/** The auth callback URL registered with Supabase, honouring the app's base path. */
export function callbackUrl(): string {
  return window.location.origin + import.meta.env.BASE_URL + 'auth/callback'
}
