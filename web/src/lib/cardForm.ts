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

/**
 * The draft after the card went from `from` to `to` (or the timezone from `timeZone` to
 * `nextZone`): untouched fields follow, typed ones stay.
 */
export function rebaseDraft(
  draft: CardDraft,
  from: Card,
  to: Card,
  timeZone: string,
  nextZone: string = timeZone,
): CardDraft {
  const typed = differences(draft, toDraft(from, timeZone))
  const next = toDraft(to, nextZone)
  return {
    title: typed.has('title') ? draft.title : next.title,
    notes: typed.has('notes') ? draft.notes : next.notes,
    dueDate: typed.has('due') ? draft.dueDate : next.dueDate,
    dueTime: typed.has('due') ? draft.dueTime : next.dueTime,
    priority: typed.has('priority') ? draft.priority : next.priority,
    assigneeId: typed.has('assignee') ? draft.assigneeId : next.assigneeId,
    isCritical: typed.has('critical') ? draft.isCritical : next.isCritical,
    criticalReason: typed.has('reason') ? draft.criticalReason : next.criticalReason,
  }
}

export interface Names {
  readonly columns: readonly { readonly id: string; readonly name: string }[]
  readonly members: readonly { readonly userId: string; readonly name: string }[]
  readonly timeZone: string
}

/** One sentence per thing that differs between two versions of a card. */
export function describeChanges(from: Card, to: Card, names: Names): string[] {
  const changed = differences(toDraft(from, names.timeZone), toDraft(to, names.timeZone))
  const lines: string[] = []
  if (from.column_id !== to.column_id) {
    const column = names.columns.find((c) => c.id === to.column_id)
    lines.push(column ? `Moved to ${column.name}.` : 'Moved to another column.')
  }
  if (changed.has('title')) lines.push(`Title is now “${to.title}”.`)
  if (changed.has('notes')) lines.push('Notes were edited.')
  if (changed.has('due')) {
    const due = to.due_at && describeDue(to.due_at, names.timeZone)
    lines.push(due ? `Due date is now ${due.label}.` : 'Due date was removed.')
  }
  if (changed.has('priority')) {
    lines.push(`Priority is now ${priorityLabel(to.priority) ?? 'none'}.`)
  }
  if (changed.has('assignee')) {
    const member = names.members.find((m) => m.userId === to.assignee_id)
    const who = to.assignee_id ? (member?.name ?? 'someone else') : 'nobody'
    lines.push(`Assigned to ${who}.`)
  }
  if (changed.has('critical')) {
    lines.push(to.critical ? 'Marked critical.' : 'No longer marked critical.')
  }
  if (changed.has('reason')) {
    lines.push(
      to.critical_reason
        ? `Critical reason is now “${to.critical_reason}”.`
        : 'Critical reason was removed.',
    )
  }
  return lines
}
