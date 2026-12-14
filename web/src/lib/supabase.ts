// The single Supabase client for the app; the session is persisted and refreshed by supabase-js.
import { createClient } from '@supabase/supabase-js'
import { config } from '@/config'
import type { Database } from '@/api/database.types'
import { AUTH_STORAGE_KEY } from '@/lib/storedSession'

export const supabase = createClient<Database>(config.supabaseUrl, config.supabasePublishableKey, {
  auth: {
    storageKey: AUTH_STORAGE_KEY,
    flowType: 'pkce',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
})
