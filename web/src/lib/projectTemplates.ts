// What the "New project" form says about each template. The source of the columns is the SQL
// function create_default_columns (supabase/migrations); projectTemplates.spec.ts keeps this in step.
import type { ProjectTemplate } from '@/api/types'

export const PROJECT_TEMPLATES = {
  business: {
    label: 'Business',
    columns: ['Backlog', 'To do', 'In progress', 'Pending approval', 'Done'],
  },
  family: { label: 'Family', columns: ['To do', 'Doing', 'Done'] },
} as const satisfies Record<ProjectTemplate, { label: string; columns: readonly string[] }>

export const TEMPLATE_IDS: readonly ProjectTemplate[] = ['business', 'family']
