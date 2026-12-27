// Reads Realtime `postgres_changes` payloads, which are unknown until checked. Anything that is not
// complete comes back as null, and the caller reads the data again instead of applying it.
import { Constants } from '@/api/database.types'
import type { Card } from '@/api/types'

export interface RowChange {
  readonly type: 'INSERT' | 'UPDATE' | 'DELETE'
  /** The row as it is now; empty for a DELETE. */
  readonly row: Readonly<Record<string, unknown>>
  /** Only the replica identity (usually the primary key) of the row before. */
  readonly old: Readonly<Record<string, unknown>>
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Null when Realtime reports a problem with the event (too large, not authorized). */
export function parseChange(payload: unknown): RowChange | null {
  if (!isRecord(payload)) return null
  const { eventType, errors } = payload
  if (eventType !== 'INSERT' && eventType !== 'UPDATE' && eventType !== 'DELETE') return null
  if (Array.isArray(errors) ? errors.length > 0 : errors !== null && errors !== undefined) {
    return null
  }
  return {
    type: eventType,
    row: isRecord(payload.new) ? payload.new : {},
    old: isRecord(payload.old) ? payload.old : {},
  }
}

export function textField(
  row: Readonly<Record<string, unknown>>,
  name: string,
): string | undefined {
  const value = row[name]
  return typeof value === 'string' ? value : undefined
}

type Check = (value: unknown) => boolean
const isText: Check = (value) => typeof value === 'string'
const isNumber: Check = (value) => typeof value === 'number' && Number.isFinite(value)
const isFlag: Check = (value) => typeof value === 'boolean'
const orNull =
  (check: Check): Check =>
  (value) =>
    value === null || check(value)

// Every column, so that an event lacking one (an unchanged large value is left out of the change
// stream) is never taken for the whole card.
const CARD_CHECKS: Readonly<Record<keyof Card, Check>> = {
  id: isText,
  project_id: isText,
  column_id: isText,
  title: isText,
  body_md: isText,
  position: isNumber,
  priority: isNumber,
  due_at: orNull(isText),
  start_at: orNull(isText),
  assignee_id: orNull(isText),
  critical: isFlag,
  critical_reason: orNull(isText),
  source: (value) => Constants.public.Enums.card_source.some((source) => source === value),
  external_ref: orNull(isText),
  external_url: orNull(isText),
  completed_at: orNull(isText),
  version: isNumber,
  created_by: orNull(isText),
  created_at: isText,
  updated_at: isText,
}

function isCard(row: Readonly<Record<string, unknown>>): row is Readonly<Card> {
  return Object.entries(CARD_CHECKS).every(([name, check]) => check(row[name]))
}

export function parseCard(row: Readonly<Record<string, unknown>>): Card | null {
  return isCard(row) ? row : null
}
