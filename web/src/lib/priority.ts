// Card priority names; the database stores 0 (none) to 3 (high).

export type PriorityLabel = 'Low' | 'Medium' | 'High'

/** Null for "none" and for anything outside the database's range. */
export function priorityLabel(priority: number): PriorityLabel | null {
  switch (priority) {
    case 1:
      return 'Low'
    case 2:
      return 'Medium'
    case 3:
      return 'High'
    default:
      return null
  }
}
