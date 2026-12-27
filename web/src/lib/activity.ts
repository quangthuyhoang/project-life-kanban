// A card event as a short sentence. Pure, and takes anything: `diff` is free-form JSON written by
// other versions and other channels, so whatever can't be read becomes a general sentence.
import { formatDueDate } from '@/lib/dates'
import { personName } from '@/lib/people'
import { priorityLabel } from '@/lib/priority'

export interface ActivityNames {
  /** Column names by id, as they are now. */
  readonly columns: ReadonlyMap<string, string>
  /** Member names by id. */
  readonly people: ReadonlyMap<string, string>
}

export interface ActivityContext extends ActivityNames {
  readonly timeZone: string
}

interface Change {
  readonly from: unknown
  readonly to: unknown
}

const CHANNELS: Readonly<Record<string, string>> = {
  claude: 'Claude',
  github: 'GitHub',
  system: 'Life Kanban',
}

const FIELD_NAMES: Readonly<Record<string, string>> = {
  title: 'title',
  body_md: 'notes',
  due_at: 'due date',
  start_at: 'start time',
  priority: 'priority',
  assignee_id: 'assignee',
  critical: 'critical flag',
  critical_reason: 'reason it is critical',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The fields of a diff that have the expected `{from, to}` shape. */
function changesOf(diff: unknown): ReadonlyMap<string, Change> {
  const changes = new Map<string, Change>()
  if (!isRecord(diff)) return changes
  for (const [field, change] of Object.entries(diff)) {
    if (isRecord(change) && 'to' in change) {
      changes.set(field, { from: change.from, to: change.to })
    }
  }
  return changes
}

function actorOf(event: Record<string, unknown>): string {
  const { origin, actor_id: actorId, profiles } = event
  const channel = typeof origin === 'string' ? CHANNELS[origin] : undefined
  if (channel) return channel
  return personName(actorId, isRecord(profiles) ? profiles.display_name : undefined)
}

function columnName(id: unknown, { columns }: ActivityContext): string {
  return (typeof id === 'string' ? columns.get(id) : undefined) ?? 'a removed column'
}

/** "from To do to Done", or null when the diff says nothing about columns. */
function route(change: Change | undefined, context: ActivityContext): string | null {
  if (!change || typeof change.to !== 'string') return null
  return `from ${columnName(change.from, context)} to ${columnName(change.to, context)}`
}

function listed(words: readonly string[]): string {
  const last = words.at(-1) ?? ''
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${last}` : last
}

/** The one thing that was edited, said in full; null when a general sentence is safer. */
function oneEdit(
  field: string,
  { from, to }: Change,
  subject: string,
  context: ActivityContext,
): string | null {
  switch (field) {
    case 'title':
      if (typeof from !== 'string' || typeof to !== 'string') return null
      // A card named by its title would be named twice.
      return subject === 'this'
        ? `renamed this from “${from}” to “${to}”`
        : `renamed “${from}” to “${to}”`
    case 'body_md':
      return `edited the notes of ${subject}`
    case 'due_at': {
      if (to === null) return `removed the due date of ${subject}`
      const due = typeof to === 'string' ? formatDueDate(to, context.timeZone) : null
      return due === null ? null : `set the due date of ${subject} to ${due}`
    }
    case 'priority': {
      if (to === 0) return `removed the priority of ${subject}`
      const label = typeof to === 'number' ? priorityLabel(to) : null
      return label === null ? null : `set the priority of ${subject} to ${label}`
    }
    case 'assignee_id':
      if (to === null) return `unassigned ${subject}`
      if (typeof to !== 'string') return null
      return `assigned ${subject} to ${context.people.get(to) ?? 'someone'}`
    case 'critical':
      if (typeof to !== 'boolean') return null
      return `marked ${subject} as ${to ? 'critical' : 'not critical'}`
    default:
      return null
  }
}

function edited(
  changes: ReadonlyMap<string, Change>,
  subject: string,
  context: ActivityContext,
): string {
  const fields = [...changes.keys()]
  // Flagging a card usually comes with the reason: that is one change to the reader.
  const main = changes.has('critical') ? fields.filter((f) => f !== 'critical_reason') : fields
  const [field] = main
  const change = field === undefined ? undefined : changes.get(field)
  if (main.length === 1 && field !== undefined && change) {
    const sentence = oneEdit(field, change, subject, context)
    if (sentence !== null) return sentence
  }
  if (main.length === 0) return `changed ${subject}`
  const names = [...new Set(main.map((name) => FIELD_NAMES[name] ?? 'details'))]
  return `changed the ${listed(names)} of ${subject}`
}

function happened(
  kind: unknown,
  changes: ReadonlyMap<string, Change>,
  subject: string,
  context: ActivityContext,
): string {
  const columns = changes.get('column_id')
  const moved = route(columns, context)
  switch (kind) {
    case 'created': {
      const to = columns?.to
      const where = typeof to === 'string' ? ` to ${columnName(to, context)}` : ''
      return `added ${subject}${where}`
    }
    case 'updated':
      return edited(changes, subject, context)
    case 'moved':
      if (moved !== null) return `moved ${subject} ${moved}`
      return changes.has('position') ? `reordered ${subject}` : `moved ${subject}`
    case 'completed':
      return moved === null ? `completed ${subject}` : `moved ${subject} ${moved}`
    case 'reopened':
      return moved === null ? `reopened ${subject}` : `reopened ${subject}, moving it ${moved}`
    case 'commented':
      return `commented on ${subject}`
    case 'deleted':
      return `deleted ${subject}`
    default:
      return `changed ${subject}`
  }
}

/** `subject` is how the card is referred to: "this" on the card itself, its title elsewhere. */
export function describeEvent(event: unknown, context: ActivityContext, subject = 'this'): string {
  if (!isRecord(event)) return `Someone changed ${subject}`
  return `${actorOf(event)} ${happened(event.kind, changesOf(event.diff), subject, context)}`
}
