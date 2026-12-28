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

const pad = (value: number, length = 2): string => String(value).padStart(length, '0')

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
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`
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

/** What a date input and a time input hold for a due date; both empty when there is none. */
export interface DueInput {
  /** `YYYY-MM-DD` */
  readonly date: string
  /** `HH:MM`, empty for a date without a time. */
  readonly time: string
}

/** Minutes the zone is ahead of UTC at the instant. */
function offsetMinutes(instant: number, timeZone: string): number {
  const { year, month, day, hour, minute } = wallTime(new Date(instant), timeZone)
  const asUtc = Date.UTC(year, month - 1, day, hour, minute)
  return Math.round((asUtc - instant) / 60_000)
}

export function toDueInput(dueAt: string | null, timeZone: string): DueInput {
  const due = dueAt === null ? null : toDate(dueAt)
  if (!due) return { date: '', time: '' }
  const { hour, minute } = wallTime(due, timeZone)
  const isDateOnly = hour === DATE_ONLY_HOUR && minute === DATE_ONLY_MINUTE
  return {
    date: dayKey(due, timeZone) ?? '',
    time: isDateOnly ? '' : `${pad(hour)}:${pad(minute)}`,
  }
}

/**
 * ISO instant with offset for what was typed in the zone, or null without a date. A time that the
 * clocks skip moves forward by the gap (2:30 becomes 3:30); a repeated one means the first.
 */
export function fromDueInput({ date, time }: DueInput, timeZone: string): string | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!day) return null
  const [hour, minute] = time ? time.split(':').map(Number) : [DATE_ONLY_HOUR, DATE_ONLY_MINUTE]
  if (hour === undefined || minute === undefined) return null
  const wall = Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]), hour, minute)
  if (Number.isNaN(wall)) return null

  // The offsets in force on either side of any clock change near that wall time.
  const before = offsetMinutes(wall - MS_PER_UTC_DAY, timeZone)
  const after = offsetMinutes(wall + MS_PER_UTC_DAY, timeZone)
  const matches = [before, after]
    .map((offset) => wall - offset * 60_000)
    .filter((instant) => wall - offsetMinutes(instant, timeZone) * 60_000 === instant)
  const instant = matches.length > 0 ? Math.min(...matches) : wall - before * 60_000

  const offset = offsetMinutes(instant, timeZone)
  const local = new Date(instant + offset * 60_000).toISOString().slice(0, 19)
  const sign = offset < 0 ? '-' : '+'
  return `${local}${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
}

/**
 * When something happened, for a list: `Just now`, `5 min ago`, `3:30 PM` today, otherwise with its
 * date. Null if it is not a date.
 */
export function formatMoment(
  instant: string,
  timeZone: string,
  now: Date = new Date(),
): string | null {
  const date = toDate(instant)
  if (!date) return null
  // A device clock a little behind the server's must not put a new comment in the future.
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60_000)
  if (minutes < 1 && minutes > -5) return 'Just now'
  if (minutes >= 1 && minutes < 60) return `${minutes} min ago`
  if (dayKey(date, timeZone) === dayKey(now, timeZone)) return formatWithTime(date, timeZone)
  const isThisYear = wallTime(date, timeZone).year === wallTime(now, timeZone).year
  return formatWithTime(date, timeZone, {
    month: 'short',
    day: 'numeric',
    year: isThisYear ? undefined : 'numeric',
  })
}

/** A due date as a fixed point in history, e.g. `Tue, Dec 29`, with the time if it has one. */
export function formatDueDate(instant: string, timeZone: string): string | null {
  const date = toDate(instant)
  if (!date) return null
  const day = format(date, timeZone, { weekday: 'short', month: 'short', day: 'numeric' })
  const { hour, minute } = wallTime(date, timeZone)
  if (hour === DATE_ONLY_HOUR && minute === DATE_ONLY_MINUTE) return day
  return `${day} at ${formatWithTime(date, timeZone)}`
}
