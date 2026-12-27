// What to call the person behind a comment or an event.

/**
 * `userId` is null once the account is deleted. A name that can't be read (RLS shows only people
 * who still share a project) is someone who has left.
 */
export function personName(userId: unknown, displayName: unknown): string {
  if (userId === null) return 'Deleted user'
  if (typeof displayName === 'string') return displayName.trim() || 'Someone'
  return typeof userId === 'string' ? 'A former member' : 'Someone'
}
