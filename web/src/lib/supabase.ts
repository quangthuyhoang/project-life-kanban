// The single Supabase client for the app; the session is persisted and refreshed by supabase-js.
import { createClient } from '@supabase/supabase-js'
import { config } from '@/config'
import type { Database } from '@/api/database.types'
import { AUTH_STORAGE_KEY } from '@/lib/storedSession'
import { LIST_TIMEOUT_MS } from '@/lib/timeout'

export const supabase = createClient<Database>(config.supabaseUrl, config.supabasePublishableKey, {
  // Cancels a read that is not answered; `within` only stops waiting for it.
  db: { timeout: LIST_TIMEOUT_MS },
  // Without the HTTP cache: with it a browser holds an identical GET back until the first has ended,
  // so a retry waits behind the read it replaces, and of two slow loads the second takes twice as long.
  global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
  auth: {
    storageKey: AUTH_STORAGE_KEY,
    flowType: 'pkce',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
})
