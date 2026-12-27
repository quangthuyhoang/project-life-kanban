// Date helpers in an explicit timezone (Intl only). Nothing here throws, so it is safe in a render.

export type DueUrgency = 'overdue' | 'today' | 'soon' | 'later'

export interface DueDescription {
  readonly label: string
  readonly urgency: DueUrgency
}

// A due date without a time is stored as 23:59 in the user's timezone and shown without a time.
const DATE_ONLY_HOUR = 23
const DATE_ONLY_MINUTE = 59
// Within this many days a weekday name is unambiguous; from a week on we show the date.
const LAST_WEEKDAY_OFFSET = 6
const MS_PER_UTC_DAY = 86_400_000
const LOCALE = 'en-US'

interface WallTime {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hour: number
  readonly minute: number
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat(LOCALE, { timeZone })
    return true
  } catch {
    return false
  }
}

export function browserTimeZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

function toDate(instant: Date | string): Date | null {
  const date = new Date(instant)
  return Number.isNaN(date.getTime()) ? null : date
}

/** An unknown zone falls back to the browser's rather than throwing. */
function format(date: Date, timeZone: string, options: Intl.DateTimeFormatOptions): string {
  const zone = isValidTimeZone(timeZone) ? timeZone : browserTimeZone()
  return new Intl.DateTimeFormat(LOCALE, { ...options, timeZone: zone }).format(date)
}

function wallTime(date: Date, timeZone: string): WallTime {
  const zone = isValidTimeZone(timeZone) ? timeZone : browserTimeZone()
  const parts = new Intl.DateTimeFormat(LOCALE, {
    timeZone: zone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(date)
  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value)
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
  }
}

function formatWithTime(
  date: Date,
  timeZone: string,
  options: Intl.DateTimeFormatOptions = {},
): string {
  // Newer ICU versions put a narrow no-break space before AM/PM.
  return format(date, timeZone, { ...options, hour: 'numeric', minute: '2-digit' }).replace(
    /\u202f/g,
    ' ',
  )
}

/** Numbers calendar days. Both sides are UTC midnights, so DST cannot skew the difference. */
function dayNumber({ year, month, day }: WallTime): number {
  return Date.UTC(year, month - 1, day) / MS_PER_UTC_DAY
}

/** `YYYY-MM-DD` of the instant in the zone, or null if the instant is not a date. */
export function dayKey(instant: Date | string, timeZone: string): string | null {
  const date = toDate(instant)
  if (!date) return null
  const { year, month, day } = wallTime(date, timeZone)
  const pad = (value: number, length: number): string => String(value).padStart(length, '0')
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`
}

/** E.g. `Saturday, December 26`, or null if the instant is not a date. */
export function formatDay(instant: Date | string, timeZone: string): string | null {
  const date = toDate(instant)
  if (!date) return null
  return format(date, timeZone, { weekday: 'long', month: 'long', day: 'numeric' })
}

/**
 * Start time such as `3:30 PM`, or null if the instant is not a date. A start on another day also
 * gets its date, so it can't read as today's.
 */
export function formatStart(
  startAt: Date | string,
  timeZone: string,
  now: Date = new Date(),
): string | null {
  const start = toDate(startAt)
  if (!start) return null
  const isToday = dayKey(start, timeZone) === dayKey(now, timeZone)
  return formatWithTime(start, timeZone, isToday ? {} : { month: 'short', day: 'numeric' })
}

/**
 * Label and urgency for a due date, or null if there is no valid date to show.
 * A completed card (`isDone`) keeps its date but is never overdue or urgent.
 */
export function describeDue(
  dueAt: string,
  timeZone: string,
  now: Date = new Date(),
  isDone = false,
): DueDescription | null {
  const due = toDate(dueAt)
  if (!due || Number.isNaN(now.getTime())) return null

  const dueWall = wallTime(due, timeZone)
  const nowWall = wallTime(now, timeZone)
  const daysAhead = dayNumber(dueWall) - dayNumber(nowWall)
  const isDateOnly = dueWall.hour === DATE_ONLY_HOUR && dueWall.minute === DATE_ONLY_MINUTE
  const isPast = isDateOnly ? daysAhead < 0 : due.getTime() < now.getTime()
  const isOverdue = isPast && !isDone

  const calendarDate = format(due, timeZone, {
    month: 'short',
    day: 'numeric',
    year: dueWall.year === nowWall.year ? undefined : 'numeric',
  })
  const time = isDateOnly ? '' : ` ${formatWithTime(due, timeZone)}`

  function dayLabel(): string {
    if (daysAhead === 0) return `Today${time}`
    if (daysAhead === 1) return 'Tomorrow'
    if (daysAhead > 1 && daysAhead <= LAST_WEEKDAY_OFFSET && due) {
      return format(due, timeZone, { weekday: 'short' })
    }
    return calendarDate
  }

  if (isOverdue) {
    const when = daysAhead === 0 ? `Today${time}` : calendarDate
    return { label: `Overdue · ${when}`, urgency: 'overdue' }
  }

  const label = dayLabel()
  if (isDone || daysAhead > LAST_WEEKDAY_OFFSET) return { label, urgency: 'later' }
  return { label, urgency: daysAhead === 0 ? 'today' : 'soon' }
}
