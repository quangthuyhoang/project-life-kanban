// Tests for the card form: what gets saved, keeping typed text and describing server changes.
import { describe, expect, it } from 'vitest'
import { describeChanges, draftChanges, mergeDraft, toDraft } from '@/lib/cardForm'
import { makeFullCard } from '@/stores/board.fixtures'

const ZONE = 'America/Chicago'
const card = makeFullCard({ body_md: 'a\r\nb', due_at: '2026-12-26T15:05:30Z' })

describe('draftChanges', () => {
  it('is empty for an untouched form, line endings and seconds included', () => {
    expect(draftChanges(toDraft(card, ZONE), card, ZONE)).toEqual({})
  })

  it('holds only what was changed, trimmed, with empty values as null', () => {
    const draft = {
      ...toDraft(makeFullCard({ assignee_id: 'u1', critical_reason: 'x' }), ZONE),
      title: '  New  ',
      assigneeId: '',
      criticalReason: ' ',
      dueDate: '2026-12-31',
    }
    const before = makeFullCard({ assignee_id: 'u1', critical_reason: 'x' })
    expect(draftChanges(draft, before, ZONE)).toEqual({
      title: 'New',
      assignee_id: null,
      critical_reason: null,
      due_at: '2026-12-31T23:59:00-06:00',
    })
  })
})

describe('mergeDraft', () => {
  it('keeps typed fields and takes the others from the newer card', () => {
    const draft = { ...toDraft(card, ZONE), title: 'typed' }
    const newer = makeFullCard({ ...card, title: 'theirs', priority: 2, version: 2 })
    expect(mergeDraft(draft, toDraft(card, ZONE), toDraft(newer, ZONE))).toMatchObject({
      title: 'typed',
      priority: 2,
    })
  })
})

describe('describeChanges', () => {
  it('says each difference in words', () => {
    const newer = makeFullCard({
      ...card,
      column_id: 'done',
      title: 'T',
      body_md: 'other',
      due_at: null,
      priority: 3,
      assignee_id: 'u1',
      critical: true,
      critical_reason: 'now',
    })
    const names = {
      columns: [{ id: 'done', name: 'Done' }],
      members: [{ userId: 'u1', name: 'Ann' }],
      timeZone: ZONE,
    }
    expect([...describeChanges(card, newer, names).values()]).toEqual([
      'Moved to Done.',
      'Title is now “T”.',
      'Notes were edited.',
      'Due date was removed.',
      'Priority is now High.',
      'Assigned to Ann.',
      'Marked critical.',
      'Critical reason is now “now”.',
    ])
  })
})
