// The single Supabase client for the app; the session is persisted and refreshed by supabase-js.
import { createClient } from '@supabase/supabase-js'
import { config } from '@/config'

// TODO(#15): add the generated `Database` generic once the types land.
export const supabase = createClient(config.supabaseUrl, config.supabasePublishableKey, {
  auth: {
    flowType: 'pkce',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
})
