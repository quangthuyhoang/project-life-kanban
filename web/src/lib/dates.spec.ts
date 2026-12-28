// Tests for the date helpers: zones, DST, midnight, the 23:59 rule and bad input.
import { describe, expect, it } from 'vitest'
import {
  browserTimeZone,
  dayKey,
  describeDue,
  formatDay,
  formatStart,
  isValidTimeZone,
  fromDueInput,
  toDueInput,
  formatMoment,
} from '@/lib/dates'

const CHICAGO = 'America/Chicago'

// Saturday 2026-12-26, 12:00 in Chicago (UTC-6).
const NOW = new Date('2026-12-26T18:00:00Z')

describe('dayKey', () => {
  it('gives the calendar day in the zone, not in UTC', () => {
    const instant = '2026-12-27T05:59:00+00:00'
    expect(dayKey(instant, CHICAGO)).toBe('2026-12-26')
    expect(dayKey(instant, 'UTC')).toBe('2026-12-27')
    expect(dayKey(instant, 'Asia/Tokyo')).toBe('2026-12-27')
  })

  it('changes exactly at local midnight', () => {
    expect(dayKey('2026-12-26T14:59:59Z', 'Asia/Tokyo')).toBe('2026-12-26')
    expect(dayKey('2026-12-26T15:00:00Z', 'Asia/Tokyo')).toBe('2026-12-27')
  })

  it('returns null for an invalid date', () => {
    expect(dayKey('not a date', CHICAGO)).toBeNull()
    expect(dayKey(new Date(Number.NaN), CHICAGO)).toBeNull()
  })

  it('falls back to the browser zone for an invalid zone', () => {
    const instant = '2026-12-26T12:00:00Z'
    expect(dayKey(instant, 'Mars/Olympus')).toBe(dayKey(instant, browserTimeZone()))
  })
})

describe('formatDay', () => {
  it('writes the weekday and date in the zone', () => {
    expect(formatDay('2026-12-27T05:00:00Z', CHICAGO)).toBe('Saturday, December 26')
  })

  it('returns null for an invalid date and does not throw for an invalid zone', () => {
    expect(formatDay('', CHICAGO)).toBeNull()
    expect(formatDay(NOW, '')).toContain('December 26')
  })
})

describe('formatStart', () => {
  it('gives only the time for a start today, with a plain space before AM/PM', () => {
    expect(formatStart('2026-12-26T21:30:00Z', CHICAGO, NOW)).toBe('3:30 PM')
  })

  it('adds the date for a start on another day', () => {
    expect(formatStart('2026-12-28T21:30:00Z', CHICAGO, NOW)).toBe('Dec 28, 3:30 PM')
  })

  it('decides what today is in the zone, not in UTC', () => {
    const start = '2026-12-27T05:00:00Z'
    expect(formatStart(start, CHICAGO, NOW)).toBe('11:00 PM')
    expect(formatStart(start, 'UTC', NOW)).toBe('Dec 27, 5:00 AM')
  })

  it('returns null for an invalid date', () => {
    expect(formatStart('not a date', CHICAGO, NOW)).toBeNull()
  })

  it('falls back to the browser zone for an invalid zone', () => {
    const start = '2026-12-26T21:30:00Z'
    expect(formatStart(start, 'Mars/Olympus', NOW)).toBe(formatStart(start, browserTimeZone(), NOW))
  })
})

describe('isValidTimeZone', () => {
  it('accepts IANA zones and rejects other strings', () => {
    expect(isValidTimeZone(CHICAGO)).toBe(true)
    expect(isValidTimeZone('Mars/Olympus')).toBe(false)
    expect(isValidTimeZone('')).toBe(false)
  })
})

describe('describeDue', () => {
  it.each([
    ['2026-12-27T05:59:00+00:00', 'Today', 'today'],
    ['2026-12-26T21:00:00Z', 'Today 3:00 PM', 'today'],
    ['2026-12-26T15:00:00Z', 'Overdue · Today 9:00 AM', 'overdue'],
    ['2026-12-25T05:59:00Z', 'Overdue · Dec 24', 'overdue'],
    ['2026-12-24T16:00:00Z', 'Overdue · Dec 24', 'overdue'],
    ['2025-12-24T16:00:00Z', 'Overdue · Dec 24, 2025', 'overdue'],
    ['2026-12-28T05:59:00Z', 'Tomorrow', 'soon'],
    ['2026-12-27T21:00:00Z', 'Tomorrow', 'soon'],
    ['2026-12-29T05:59:00Z', 'Mon', 'soon'],
    ['2027-01-02T05:59:00Z', 'Fri', 'soon'],
    ['2027-01-03T05:59:00Z', 'Jan 2, 2027', 'later'],
  ])('describes %s as "%s" (%s)', (dueAt, label, urgency) => {
    expect(describeDue(dueAt, CHICAGO, NOW)).toEqual({ label, urgency })
  })

  it('leaves the year off a later date in the current year', () => {
    const now = new Date('2026-03-01T12:00:00Z')
    expect(describeDue('2026-04-09T17:00:00Z', 'UTC', now)).toEqual({
      label: 'Apr 9',
      urgency: 'later',
    })
  })

  it('keeps a date-only card due today until the day is over', () => {
    const dueAt = '2026-12-27T05:59:00Z'
    const lastSecond = new Date('2026-12-27T05:59:59Z')
    const midnight = new Date('2026-12-27T06:00:00Z')
    expect(describeDue(dueAt, CHICAGO, lastSecond)).toEqual({ label: 'Today', urgency: 'today' })
    expect(describeDue(dueAt, CHICAGO, midnight)).toEqual({
      label: 'Overdue · Dec 26',
      urgency: 'overdue',
    })
  })

  it('treats a timed card as overdue only once the instant has passed', () => {
    const dueAt = '2026-12-26T18:00:00Z'
    expect(describeDue(dueAt, CHICAGO, NOW)?.urgency).toBe('today')
    expect(describeDue(dueAt, CHICAGO, new Date(NOW.getTime() + 1000))?.urgency).toBe('overdue')
  })

  it('applies the 23:59 rule in the zone given, not in UTC', () => {
    const dueAt = '2026-12-26T14:59:00Z'
    const now = new Date('2026-12-26T01:00:00Z')
    expect(describeDue(dueAt, 'Asia/Tokyo', now)?.label).toBe('Today')
    expect(describeDue('2026-12-26T23:59:00Z', 'Asia/Tokyo', now)?.label).toBe('Tomorrow')
  })

  it('counts the 23-hour day when clocks spring forward', () => {
    // 2027-03-13 23:30 in Chicago; the 14th has only 23 hours.
    const now = new Date('2027-03-14T05:30:00Z')
    expect(describeDue('2027-03-15T04:59:00Z', CHICAGO, now)?.label).toBe('Tomorrow')
    expect(describeDue('2027-03-16T04:59:00Z', CHICAGO, now)?.label).toBe('Mon')
  })

  it('counts the 25-hour day when clocks fall back', () => {
    // 2026-11-01 00:30 in Chicago; 24 hours later it is still the 1st.
    const now = new Date('2026-11-01T05:30:00Z')
    expect(describeDue('2026-11-02T05:59:00Z', CHICAGO, now)?.label).toBe('Today')
    expect(describeDue('2026-11-03T05:59:00Z', CHICAGO, now)?.label).toBe('Tomorrow')
  })

  it.each([
    ['2026-12-25T05:59:00Z', 'Dec 24'],
    ['2026-12-26T15:00:00Z', 'Today 9:00 AM'],
    ['2026-12-28T05:59:00Z', 'Tomorrow'],
  ])('never marks a completed card overdue or urgent (%s)', (dueAt, label) => {
    expect(describeDue(dueAt, CHICAGO, NOW, true)).toEqual({ label, urgency: 'later' })
  })

  it('returns null for an invalid date', () => {
    expect(describeDue('soon', CHICAGO, NOW)).toBeNull()
    expect(describeDue('2026-12-26T18:00:00Z', CHICAGO, new Date('x'))).toBeNull()
  })

  it('does not throw for an invalid zone', () => {
    expect(describeDue('2026-12-24T16:00:00Z', 'nowhere', NOW)?.urgency).toBe('overdue')
  })
})

describe('due date inputs', () => {
  const zone = 'America/Chicago'

  it('saves a date without a time as 23:59 local, with its offset', () => {
    expect(fromDueInput({ date: '2026-12-26', time: '' }, zone)).toBe('2026-12-26T23:59:00-06:00')
    expect(fromDueInput({ date: '2026-07-01', time: '' }, zone)).toBe('2026-07-01T23:59:00-05:00')
    expect(fromDueInput({ date: '2026-07-01', time: '09:30' }, 'Asia/Kolkata')).toBe(
      '2026-07-01T09:30:00+05:30',
    )
  })

  it('moves a time the clocks skip forward, and takes the first of a repeated one', () => {
    // 2026-03-08 2:00 jumps to 3:00; 2026-11-01 1:00-2:00 happens twice.
    expect(fromDueInput({ date: '2026-03-08', time: '02:30' }, zone)).toBe(
      '2026-03-08T03:30:00-05:00',
    )
    expect(fromDueInput({ date: '2026-11-01', time: '01:30' }, zone)).toBe(
      '2026-11-01T01:30:00-05:00',
    )
  })

  it('is null without a date', () => {
    expect(fromDueInput({ date: '', time: '10:00' }, zone)).toBeNull()
  })

  it('reads an instant back in the zone, hiding the date-only time', () => {
    expect(toDueInput('2026-12-27T05:59:00Z', zone)).toEqual({ date: '2026-12-26', time: '' })
    expect(toDueInput('2026-12-26T15:05:00Z', zone)).toEqual({ date: '2026-12-26', time: '09:05' })
    expect(toDueInput(null, zone)).toEqual({ date: '', time: '' })
  })
})

describe('formatMoment', () => {
  const now = new Date('2026-12-27T18:00:00Z')
  const moment = (instant: string) => formatMoment(instant, 'America/Chicago', now)

  it('is relative for the last hour, then a time, then a date', () => {
    expect(moment('2026-12-27T17:59:30Z')).toBe('Just now')
    expect(moment('2026-12-27T18:02:00Z')).toBe('Just now')
    expect(moment('2026-12-27T17:55:00Z')).toBe('5 min ago')
    expect(moment('2026-12-27T15:00:00Z')).toBe('9:00 AM')
    // The evening before in Chicago, although the same day in UTC.
    expect(moment('2026-12-27T04:00:00Z')).toBe('Dec 26, 10:00 PM')
    expect(moment('2025-12-27T18:00:00Z')).toBe('Dec 27, 2025, 12:00 PM')
    expect(moment('nonsense')).toBeNull()
  })
})
