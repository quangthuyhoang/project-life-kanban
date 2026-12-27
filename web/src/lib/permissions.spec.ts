// Tests for the client's copy of the role table (ARCHITECTURE section 7).
import { describe, expect, it } from 'vitest'
import { canMoveCard, roleAllows } from '@/lib/permissions'

describe('roleAllows', () => {
  it.each([
    ['viewer', false],
    ['approver', false],
    ['editor', true],
    ['owner', true],
    [null, false],
  ] as const)('lets %s create and edit: %s', (role, allowed) => {
    expect(roleAllows(role, 'create_card')).toBe(allowed)
    expect(roleAllows(role, 'edit_card')).toBe(allowed)
  })
})

describe('canMoveCard', () => {
  it.each([
    ['editor', 'todo', 'done', true],
    ['editor', 'todo', 'pending_approval', true],
    ['editor', 'pending_approval', 'done', false],
    ['editor', 'pending_approval', 'pending_approval', true],
    ['approver', 'pending_approval', 'done', true],
    ['approver', 'pending_approval', 'pending_approval', false],
    ['approver', 'todo', 'done', false],
    ['owner', 'pending_approval', 'todo', true],
    ['viewer', 'todo', 'done', false],
  ] as const)('%s from %s to %s: %s', (role, from, to, allowed) => {
    expect(canMoveCard(role, from, to)).toBe(allowed)
  })
})
