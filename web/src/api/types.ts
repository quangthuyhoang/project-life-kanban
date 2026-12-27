// Friendly aliases over the generated API and database types (schema.d.ts, database.types.ts).
// Never hand-write row or response shapes elsewhere: import them from here.
import type { components } from '@/api/schema'
import type { Database } from '@/api/database.types'

export type Me = components['schemas']['MeOut']

export type Card = components['schemas']['CardOut']
export type CardCreate = components['schemas']['CardCreate']
export type CardUpdate = components['schemas']['CardUpdate']
/** The fields of an edit or move; the version travels separately. */
export type CardChanges = Omit<CardUpdate, 'version'>

export type Project = components['schemas']['ProjectOut']
export type ProjectCreate = components['schemas']['ProjectCreate']
export type ProjectUpdate = components['schemas']['ProjectUpdate']
export type ProjectTemplate = components['schemas']['ProjectTemplate']
export type Column = components['schemas']['ColumnOut']
export type ColumnCreate = components['schemas']['ColumnCreate']
export type ColumnUpdate = components['schemas']['ColumnUpdate']

export type Comment = components['schemas']['CommentOut']
export type CommentCreate = components['schemas']['CommentCreate']
export type CommentUpdate = components['schemas']['CommentUpdate']

export type TodayItem = components['schemas']['TodayItemOut']
export type TodayPin = components['schemas']['TodayPin']
export type TodayCard = components['schemas']['TodayCardOut']
export type ProjectProgress = Database['public']['Functions']['week_progress']['Returns'][number]

export type MemberRole = Database['public']['Enums']['member_role']
export type ColumnCategory = Database['public']['Enums']['column_category']

export type Tables<T extends keyof Database['public']['Tables']> =
  Database['public']['Tables'][T]['Row']

type TodayCandidateRow = Database['public']['Functions']['today_candidates']['Returns'][number]

// supabase gen types reports these RPC columns as non-null, but they are null in practice
// (rank and done_at for unpinned cards; due_at and start_at are nullable card columns).
type NullableTodayColumns = 'rank' | 'done_at' | 'due_at' | 'start_at'

export type TodayCandidate = Omit<TodayCandidateRow, NullableTodayColumns> & {
  [K in NullableTodayColumns]: TodayCandidateRow[K] | null
}
