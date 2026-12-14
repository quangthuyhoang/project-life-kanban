// Compile-time checks that the generated types and their aliases line up (run by vue-tsc).
import { describe, expectTypeOf, it } from 'vitest'
import type { Me, Tables, TodayCandidate } from '@/api/types'

describe('generated type aliases', () => {
  it('exposes the /api/me response shape', () => {
    expectTypeOf<Me>().toHaveProperty('display_name').toEqualTypeOf<string>()
    expectTypeOf<Me['email']>().toEqualTypeOf<string | null>()
  })

  it('exposes table rows', () => {
    expectTypeOf<Tables<'projects'>>().toHaveProperty('id').toEqualTypeOf<string>()
    expectTypeOf<Tables<'projects'>>().toHaveProperty('name').toEqualTypeOf<string>()
  })

  it('marks the nullable today_candidates columns as nullable', () => {
    expectTypeOf<TodayCandidate['rank']>().toEqualTypeOf<number | null>()
    expectTypeOf<TodayCandidate['done_at']>().toEqualTypeOf<string | null>()
    expectTypeOf<TodayCandidate['due_at']>().toEqualTypeOf<string | null>()
    expectTypeOf<TodayCandidate['start_at']>().toEqualTypeOf<string | null>()
    expectTypeOf<TodayCandidate['title']>().toEqualTypeOf<string>()
  })
})
