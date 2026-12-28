// The card sheet's form: its fields, what differs from the server's card, keeping typed text when
// that card changes underneath, and saying in words what changed.
import { describeDue, fromDueInput, toDueInput } from '@/lib/dates'
import { priorityLabel } from '@/lib/priority'
import type { Card, CardChanges } from '@/api/types'

/** Mirrors TITLE_MAX_LENGTH in api/app/schemas/cards.py. */
export const TITLE_MAX_LENGTH = 200

export interface CardDraft {
  readonly title: string
  readonly notes: string
  readonly dueDate: string
  readonly dueTime: string
  readonly priority: number
  /** Empty when nobody is assigned. */
  readonly assigneeId: string
  readonly isCritical: boolean
  readonly criticalReason: string
}

export function toDraft(card: Card, timeZone: string): CardDraft {
  const due = toDueInput(card.due_at, timeZone)
  return {
    title: card.title,
    notes: card.body_md.replace(/\r\n?/g, '\n'),
    dueDate: due.date,
    dueTime: due.time,
    priority: card.priority,
    assigneeId: card.assignee_id ?? '',
    isCritical: card.critical,
    criticalReason: card.critical_reason ?? '',
  }
}

// The form's fields, grouped as they are saved; each is compared and replaced as a whole.
const FIELDS = {
  title: (d: CardDraft) => d.title.trim(),
  notes: (d: CardDraft) => d.notes,
  due: (d: CardDraft) => (d.dueDate ? `${d.dueDate} ${d.dueTime}` : ''),
  priority: (d: CardDraft) => d.priority,
  assignee: (d: CardDraft) => d.assigneeId,
  critical: (d: CardDraft) => d.isCritical,
  reason: (d: CardDraft) => d.criticalReason.trim(),
} as const

type Field = keyof typeof FIELDS

function differences(a: CardDraft, b: CardDraft): ReadonlySet<Field> {
  const names = Object.keys(FIELDS) as Field[]
  return new Set(names.filter((name) => FIELDS[name](a) !== FIELDS[name](b)))
}

/** What saving the draft would change on `card`; empty when there is nothing to save. */
export function draftChanges(draft: CardDraft, card: Card, timeZone: string): CardChanges {
  const changed = differences(draft, toDraft(card, timeZone))
  const due = { date: draft.dueDate, time: draft.dueTime }
  return {
    ...(changed.has('title') && { title: draft.title.trim() }),
    ...(changed.has('notes') && { body_md: draft.notes }),
    ...(changed.has('due') && { due_at: fromDueInput(due, timeZone) }),
    ...(changed.has('priority') && { priority: draft.priority }),
    ...(changed.has('assignee') && { assignee_id: draft.assigneeId || null }),
    ...(changed.has('critical') && { critical: draft.isCritical }),
    ...(changed.has('reason') && { critical_reason: draft.criticalReason.trim() || null }),
  }
}

type Parts = { -readonly [Key in keyof CardDraft]: CardDraft[Key] }

/** Copies one field, or the pair of inputs that make up one, from `source` onto `target`. */
function copyField(target: Parts, source: CardDraft, field: Field): void {
  switch (field) {
    case 'title':
      target.title = source.title
      return
    case 'notes':
      target.notes = source.notes
      return
    case 'due':
      target.dueDate = source.dueDate
      target.dueTime = source.dueTime
      return
    case 'priority':
      target.priority = source.priority
      return
    case 'assignee':
      target.assigneeId = source.assigneeId
      return
    case 'critical':
      target.isCritical = source.isCritical
      return
    case 'reason':
      target.criticalReason = source.criticalReason
      return
    default: {
      const unknown: never = field
      return unknown
    }
  }
}

/** `next`, except that the fields typed since `seen` keep what was typed. */
export function mergeDraft(draft: CardDraft, seen: CardDraft, next: CardDraft): CardDraft {
  const merged: Parts = { ...next }
  for (const field of differences(draft, seen)) copyField(merged, draft, field)
  return merged
}

export function isSameDraft(a: CardDraft, b: CardDraft): boolean {
  return differences(a, b).size === 0
}

export interface Names {
  readonly columns: readonly { readonly id: string; readonly name: string }[]
  readonly members: readonly { readonly userId: string; readonly name: string }[]
  readonly timeZone: string
}

/** One sentence per thing that differs between two versions of a card, by field. */
export function describeChanges(from: Card, to: Card, names: Names): ReadonlyMap<string, string> {
  const changed = differences(toDraft(from, names.timeZone), toDraft(to, names.timeZone))
  const lines = new Map<string, string>()
  if (from.column_id !== to.column_id) {
    const column = names.columns.find((c) => c.id === to.column_id)
    lines.set('column', column ? `Moved to ${column.name}.` : 'Moved to another column.')
  }
  if (changed.has('title')) lines.set('title', `Title is now “${to.title}”.`)
  if (changed.has('notes')) lines.set('notes', 'Notes were edited.')
  if (changed.has('due')) {
    const due = to.due_at && describeDue(to.due_at, names.timeZone)
    lines.set('due', due ? `Due date is now ${due.label}.` : 'Due date was removed.')
  }
  if (changed.has('priority')) {
    lines.set('priority', `Priority is now ${priorityLabel(to.priority) ?? 'none'}.`)
  }
  if (changed.has('assignee')) {
    const member = names.members.find((m) => m.userId === to.assignee_id)
    const who = to.assignee_id ? (member?.name ?? 'someone else') : 'nobody'
    lines.set('assignee', `Assigned to ${who}.`)
  }
  if (changed.has('critical')) {
    lines.set('critical', to.critical ? 'Marked critical.' : 'No longer marked critical.')
  }
  if (changed.has('reason')) {
    lines.set(
      'reason',
      to.critical_reason
        ? `Critical reason is now “${to.critical_reason}”.`
        : 'Critical reason was removed.',
    )
  }
  return lines
}
