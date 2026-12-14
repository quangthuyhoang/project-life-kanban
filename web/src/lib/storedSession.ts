// Reads the session supabase-js persisted, for the offline case where getSession() cannot refresh.
import type { Session } from '@supabase/supabase-js'

/** Explicit so the auth store and the Supabase client agree on where the session lives. */
export const AUTH_STORAGE_KEY = 'life-kanban-auth'

function isStoredSession(value: unknown): value is Session {
  if (typeof value !== 'object' || value === null) return false
  if (!('access_token' in value) || typeof value.access_token !== 'string') return false
  if (!('refresh_token' in value) || typeof value.refresh_token !== 'string') return false
  return 'user' in value && typeof value.user === 'object' && value.user !== null
}

/** The last session supabase-js saved (possibly with an expired access token), or null. */
export function readStoredSession(): Session | null {
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY)
    if (raw === null) return null
    const parsed: unknown = JSON.parse(raw)
    return isStoredSession(parsed) ? parsed : null
  } catch {
    // Unreadable storage or corrupt JSON: treat as signed out.
    return null
  }
}
