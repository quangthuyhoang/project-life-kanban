// Tests for serverNotice: which wording wins when several server problems overlap.
import { describe, expect, it } from 'vitest'
import { serverNotice } from '@/lib/serverNotice'

describe('serverNotice', () => {
  it('shows the unreachable wording when offline, even with a rejected session', () => {
    expect(serverNotice('offline', true)?.banner).toContain('Home server unreachable')
  })

  it('shows the sign-in wording for a rejected session while the server is reachable', () => {
    expect(serverNotice('online', true)?.reason).toContain("couldn't verify your sign-in")
  })

  it('returns null when all is well', () => {
    expect(serverNotice('online', false)).toBeNull()
  })
})
