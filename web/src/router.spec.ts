// Tests for the router's scroll behaviour.
import { describe, expect, it, vi } from 'vitest'
import { createMemoryHistory } from 'vue-router'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))

import { createAppRouter } from '@/router'

const router = createAppRouter(createMemoryHistory())

function scrollFor(to: string, from: string, saved: { left: number; top: number } | null = null) {
  return router.options.scrollBehavior?.(location(to), location(from), saved)
}

/** A resolved location types a missing name as null; the hook is given undefined. */
function location(path: string) {
  const resolved = router.resolve(path)
  return { ...resolved, name: resolved.name ?? undefined }
}

describe('scroll behaviour', () => {
  it('opens another screen at the top', () => {
    expect(scrollFor('/projects', '/today')).toEqual({ top: 0 })
  })

  it('returns to where a screen was on back and forward', () => {
    expect(scrollFor('/today', '/projects', { left: 0, top: 240 })).toEqual({ left: 0, top: 240 })
  })

  it.each([
    ['/projects/p1?card=c1', '/projects/p1'],
    ['/projects/p1', '/projects/p1?card=c1'],
    ['/today#end', '/today'],
  ])('does not move for %s from %s', (to, from) => {
    expect(scrollFor(to, from)).toBe(false)
    expect(scrollFor(to, from, { left: 0, top: 240 })).toBe(false)
  })
})
