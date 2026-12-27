// Shared by the columns sheet and whoever runs its writes.

/** Mirrors NAME_MAX_LENGTH in api/app/schemas/columns.py. */
export const COLUMN_NAME_MAX_LENGTH = 40

/** The control a column write belongs to. */
export type ColumnArea = 'name' | 'category' | 'order' | 'add'

/** `new` stands for the column being added. */
export function columnProblemKey(columnId: string, area: ColumnArea): string {
  return `${columnId}:${area}`
}
