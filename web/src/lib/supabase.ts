// The single Supabase client for the app; the session is persisted and refreshed by supabase-js.
import { createClient } from '@supabase/supabase-js'
import { config } from '@/config'
import type { Database } from '@/api/database.types'

export const supabase = createClient<Database>(config.supabaseUrl, config.supabasePublishableKey, {
  auth: {
    flowType: 'pkce',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
})
