// Test fixtures for Today: a candidate row factory.
import type { TodayCandidate } from '@/api/types'

export function candidate(overrides: Partial<TodayCandidate> = {}): TodayCandidate {
  return {
    card_id: 'c1',
    project_id: 'p1',
    project_name: 'Shop',
    title: 'Order boxes',
    column_id: 'col1',
    column_category: 'todo',
    due_at: null,
    start_at: null,
    critical: false,
    priority: 0,
    source: 'manual',
    rank: null,
    done_at: null,
    reasons: ['due'],
    version: 1,
    ...overrides,
  }
}
