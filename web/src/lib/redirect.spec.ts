// Tests for redirect validation and the sessionStorage round trip.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { callbackUrl, consumeRedirect, saveRedirect, toSafeRedirect } from '@/lib/redirect'

describe('toSafeRedirect', () => {
  it.each(['/projects', '/projects?x=1#a', '/'])('accepts %s', (value) => {
    expect(toSafeRedirect(value)).toBe(value)
  })

  it.each([
    '//evil.com',
    '/\\evil.com',
    'https://evil.com',
    'javascript:alert(1)',
    'projects',
    '/a\nb',
    '',
    null,
    undefined,
    ['/projects'],
    42,
  ])('rejects %s', (value) => {
    expect(toSafeRedirect(value)).toBeNull()
  })
})

describe('saveRedirect / consumeRedirect', () => {
  beforeEach(() => sessionStorage.clear())

  it('round-trips a safe path once', () => {
    saveRedirect('/projects')
    expect(consumeRedirect()).toBe('/projects')
    expect(consumeRedirect()).toBeNull()
  })

  it('does not store an unsafe path', () => {
    saveRedirect('//evil.com')
    expect(consumeRedirect()).toBeNull()
  })

  it('ignores a tampered stored value', () => {
    sessionStorage.setItem('auth.redirect', 'https://evil.com')
    expect(consumeRedirect()).toBeNull()
  })
})

describe('callbackUrl', () => {
  beforeEach(() => vi.stubEnv('BASE_URL', '/project-life-kanban/'))
  afterEach(() => vi.unstubAllEnvs())

  it('points at the callback route under the app base path', () => {
    expect(callbackUrl()).toMatch(/\/project-life-kanban\/auth\/callback$/)
  })
})
