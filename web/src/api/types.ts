// Friendly aliases over the generated API and database types (schema.d.ts, database.types.ts).
// Never hand-write row or response shapes elsewhere: import them from here.
import type { components } from '@/api/schema'
import type { Database } from '@/api/database.types'

export type Me = components['schemas']['MeOut']

export type Tables<T extends keyof Database['public']['Tables']> =
  Database['public']['Tables'][T]['Row']

type TodayCandidateRow = Database['public']['Functions']['today_candidates']['Returns'][number]

// supabase gen types reports these RPC columns as non-null, but they are null in practice
// (rank and done_at for unpinned cards; due_at and start_at are nullable card columns).
type NullableTodayColumns = 'rank' | 'done_at' | 'due_at' | 'start_at'

export type TodayCandidate = Omit<TodayCandidateRow, NullableTodayColumns> & {
  [K in NullableTodayColumns]: TodayCandidateRow[K] | null
}
