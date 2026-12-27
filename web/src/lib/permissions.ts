// Which card changes a role allows, to hide or disable controls. The server stays the authority:
// this mirrors ARCHITECTURE section 7 as coded in api/app/permissions.py (ROLE_ACTIONS, move_action).
import type { ColumnCategory, MemberRole } from '@/api/types'

export type CardAction = 'create_card' | 'edit_card' | 'move_card' | 'move_out_of_approval'

const ROLE_ACTIONS: Readonly<Record<MemberRole, readonly CardAction[]>> = {
  viewer: [],
  approver: ['move_out_of_approval'],
  editor: ['create_card', 'edit_card', 'move_card'],
  owner: ['create_card', 'edit_card', 'move_card', 'move_out_of_approval'],
}

/** False for a null role: not a member, or not known yet. */
export function roleAllows(role: MemberRole | null, action: CardAction): boolean {
  return role !== null && ROLE_ACTIONS[role].includes(action)
}

/** Whether the role may move a card from a `source` column into a `target` one. */
export function canMoveCard(
  role: MemberRole | null,
  source: ColumnCategory,
  target: ColumnCategory,
): boolean {
  const leavesApproval = source === 'pending_approval' && target !== 'pending_approval'
  return roleAllows(role, leavesApproval ? 'move_out_of_approval' : 'move_card')
}
