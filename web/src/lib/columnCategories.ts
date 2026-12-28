// Plain names for the column categories and what each one does.
import type { ColumnCategory } from '@/api/types'

export const COLUMN_CATEGORIES = {
  inbox: { label: 'Inbox', hint: 'For new, unsorted cards. Critical ones here show on Today.' },
  backlog: { label: 'Backlog', hint: 'For ideas and work for later.' },
  todo: { label: 'To do', hint: 'For work that is ready to start.' },
  in_progress: { label: 'In progress', hint: 'Cards here that are assigned to you show on Today.' },
  blocked: { label: 'Waiting', hint: 'For work that is stuck until something else happens.' },
  pending_approval: {
    label: 'Needs approval',
    hint: 'Only an approver or owner can move cards out of it.',
  },
  done: { label: 'Done', hint: 'Cards here count as completed.' },
} as const satisfies Record<ColumnCategory, { label: string; hint: string }>

function isColumnCategory(value: string): value is ColumnCategory {
  return Object.hasOwn(COLUMN_CATEGORIES, value)
}

export const CATEGORY_IDS: readonly ColumnCategory[] =
  Object.keys(COLUMN_CATEGORIES).filter(isColumnCategory)

/** The category a form value names, or null. */
export function toColumnCategory(value: string): ColumnCategory | null {
  return isColumnCategory(value) ? value : null
}
