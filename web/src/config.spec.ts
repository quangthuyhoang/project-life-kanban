// Tests for config.ts: required env vars are validated on import.
import { afterEach, describe, expect, it, vi } from 'vitest'

const VARS = {
  VITE_SUPABASE_URL: 'http://127.0.0.1:54321',
  VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
  VITE_API_BASE_URL: 'http://127.0.0.1:8000',
}

describe('config', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('returns values when all vars are present', async () => {
    for (const [key, value] of Object.entries(VARS)) vi.stubEnv(key, value)
    vi.resetModules()
    const { config } = await import('./config')
    expect(config).toEqual({
      supabaseUrl: VARS.VITE_SUPABASE_URL,
      supabasePublishableKey: VARS.VITE_SUPABASE_PUBLISHABLE_KEY,
      apiBaseUrl: VARS.VITE_API_BASE_URL,
    })
    expect(Object.isFrozen(config)).toBe(true)
  })

  it('throws on a missing var', async () => {
    for (const [key, value] of Object.entries(VARS)) vi.stubEnv(key, value)
    vi.stubEnv('VITE_API_BASE_URL', '')
    vi.resetModules()
    await expect(import('./config')).rejects.toThrow('Missing env var VITE_API_BASE_URL')
  })
})
