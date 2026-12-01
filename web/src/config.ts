// Validated, frozen runtime config read from Vite env vars; fails fast when one is missing.
function requireEnv(name: keyof ImportMetaEnv): string {
  const value = import.meta.env[name]
  if (!value) throw new Error(`Missing env var ${name}`)
  return value
}

export interface Config {
  readonly supabaseUrl: string
  readonly supabasePublishableKey: string
  readonly apiBaseUrl: string
}

export const config: Readonly<Config> = Object.freeze({
  supabaseUrl: requireEnv('VITE_SUPABASE_URL'),
  supabasePublishableKey: requireEnv('VITE_SUPABASE_PUBLISHABLE_KEY'),
  apiBaseUrl: requireEnv('VITE_API_BASE_URL'),
})
