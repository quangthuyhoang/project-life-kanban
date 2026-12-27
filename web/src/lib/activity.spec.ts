// Tests for the sentences of the activity feed: every event kind, and anything a diff might hold.
import { describe, expect, it } from 'vitest'
import { describeEvent, type ActivityContext } from '@/lib/activity'

const context: ActivityContext = {
  columns: new Map([
    ['todo', 'To do'],
    ['done', 'Done'],
  ]),
  people: new Map([['u2', 'Ben']]),
  timeZone: 'America/Chicago',
}

function event(kind: unknown, diff: unknown = {}, extra: object = {}) {
  return {
    kind,
    diff,
    actor_id: 'u1',
    origin: 'user',
    profiles: { display_name: 'Quang' },
    ...extra,
  }
}

const change = (from: unknown, to: unknown) => ({ from, to })
const say = (value: unknown, subject?: string) => describeEvent(value, context, subject)

describe('every kind of event', () => {
  it.each([
    ['created', { column_id: change(null, 'todo') }, 'Quang added this to To do'],
    ['created', {}, 'Quang added this'],
    ['moved', { column_id: change('todo', 'done') }, 'Quang moved this from To do to Done'],
    ['moved', { position: change(1, 2) }, 'Quang reordered this'],
    [
      'completed',
      { column_id: change('todo', 'done'), completed_at: change(null, 'x') },
      'Quang moved this from To do to Done',
    ],
    ['completed', { completed_at: change(null, 'x') }, 'Quang completed this'],
    [
      'reopened',
      { column_id: change('done', 'todo') },
      'Quang reopened this, moving it from Done to To do',
    ],
    ['reopened', { completed_at: change('x', null) }, 'Quang reopened this'],
    ['commented', { comment_id: change(null, 'c') }, 'Quang commented on this'],
    ['deleted', {}, 'Quang deleted this'],
    ['updated', { body_md: change('a', 'b') }, 'Quang edited the notes of this'],
  ])('%s %j', (kind, diff, sentence) => {
    expect(say(event(kind, diff))).toBe(sentence)
  })

  it.each([
    [{ title: change('Old', 'New') }, 'Quang renamed this from “Old” to “New”'],
    [
      { due_at: change(null, '2026-12-30T05:59:00Z') },
      'Quang set the due date of this to Tue, Dec 29',
    ],
    [
      { due_at: change(null, '2026-12-29T21:00:00Z') },
      'Quang set the due date of this to Tue, Dec 29 at 3:00 PM',
    ],
    [{ due_at: change('x', null) }, 'Quang removed the due date of this'],
    [{ priority: change(0, 3) }, 'Quang set the priority of this to High'],
    [{ priority: change(2, 0) }, 'Quang removed the priority of this'],
    [{ assignee_id: change(null, 'u2') }, 'Quang assigned this to Ben'],
    [{ assignee_id: change(null, 'gone') }, 'Quang assigned this to someone'],
    [{ assignee_id: change('u2', null) }, 'Quang unassigned this'],
    [{ critical: change(false, true) }, 'Quang marked this as critical'],
    [
      { critical: change(true, false), critical_reason: change('why', null) },
      'Quang marked this as not critical',
    ],
    [
      { title: change('a', 'b'), body_md: change('', 'n'), priority: change(0, 1) },
      'Quang changed the title, notes and priority of this',
    ],
    [{ external_url: change(null, 'x') }, 'Quang changed the details of this'],
  ])('updated %j', (diff, sentence) => {
    expect(say(event('updated', diff))).toBe(sentence)
  })

  it('names the card by the subject it is given', () => {
    expect(say(event('commented'), '“Gate”')).toBe('Quang commented on “Gate”')
    expect(say(event('updated', { title: change('Old', 'New') }), '“New”')).toBe(
      'Quang renamed “Old” to “New”',
    )
  })

  it('says a column that no longer exists is a removed one', () => {
    expect(say(event('moved', { column_id: change('gone', 'done') }))).toBe(
      'Quang moved this from a removed column to Done',
    )
  })
})

describe('who did it', () => {
  it.each([
    [{ actor_id: null, profiles: null }, 'Deleted user'],
    [{ profiles: null }, 'A former member'],
    [{ profiles: { display_name: '  ' } }, 'Someone'],
    [{ origin: 'claude' }, 'Claude'],
    [{ origin: 'github' }, 'GitHub'],
    [{ origin: 'system', actor_id: null }, 'Life Kanban'],
  ])('%j', (extra, who) => {
    expect(say(event('completed', {}, extra))).toBe(`${who} completed this`)
  })
})

describe('what can’t be read', () => {
  it.each([null, undefined, 7, 'moved', []])('is a general sentence for %j', (value) => {
    expect(say(value)).toBe('Someone changed this')
  })

  it.each([null, 'x', 3, [], { title: 'x' }, { title: null }, { column_id: 5 }])(
    'never breaks on the diff %j',
    (diff) => {
      expect(say(event('updated', diff))).toMatch(/^Quang changed .*this$/)
      expect(say(event('moved', diff))).toBe('Quang moved this')
      expect(say(event('completed', diff))).toBe('Quang completed this')
    },
  )

  it.each([
    { title: change(1, 2) },
    { priority: change(0, 'high') },
    { priority: change(0, 9) },
    { due_at: change(null, 'not a date') },
    { due_at: change(null, 4) },
    { assignee_id: change(null, 4) },
    { critical: change(null, 'yes') },
  ])('falls back to naming the field for %j', (diff) => {
    expect(say(event('updated', diff))).toMatch(/^Quang changed the [a-z ]+ of this$/)
  })

  it.each(['archived', 5, undefined])('has a sentence for the unknown kind %j', (kind) => {
    expect(say(event(kind))).toBe('Quang changed this')
  })
})
