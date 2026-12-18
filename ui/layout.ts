import { m } from '../m'
import { WEEKDAYS, type Weekday } from '../recurrence'
import { addDays, dayStart, minutesOfDay, parseDay, weekdayOf } from '../time'

/**
 * Calendar layout (pure; the page and its components): which days a view
 * shows, how to step through them, and where an event sits on a day — all in
 * the viewer's own time zone.
 */

export const VIEWS = ['day', 'week', 'month'] as const
export type View = (typeof VIEWS)[number]

/** In the person's UI language: functions, read at render time. */
export const VIEW_LABELS: Record<View, () => string> = {
  day: m.calendar_views_day,
  week: m.calendar_views_week,
  month: m.calendar_views_month,
}

/** The `?view=` value: week when there is none; anything else is refused. */
export function parseView(value: string | null): View {
  if (value === null || value === '') return 'week'
  if ((VIEWS as readonly string[]).includes(value)) return value as View
  throw new Error(`view must be day, week or month, got ${JSON.stringify(value)}`)
}

const monday = (day: string) => addDays(day, -weekdayOf(day))
const firstOfMonth = (day: string) => `${day.slice(0, 7)}-01`

/** The days a view shows (a month: six whole Monday-to-Sunday weeks around it). */
export function viewDays(view: View, date: string): string[] {
  const first = view === 'day' ? date : view === 'week' ? monday(date) : monday(firstOfMonth(date))
  const count = view === 'day' ? 1 : view === 'week' ? 7 : 42
  return Array.from({ length: count }, (_, i) => addDays(first, i))
}

/** Of a week's days, the ones shown: the work days. */
export function daysOn(days: readonly string[], on: readonly Weekday[]): string[] {
  return days.filter((day) => on.includes(WEEKDAYS[weekdayOf(day)]))
}

/** What a week without some of its days leaves out: the items on none of the shown days, and whether the left-out days are the weekend. */
export function leftOut<T extends Timed>(items: readonly T[], all: readonly string[], shown: readonly string[], tz: string): { count: number; weekend: boolean } {
  const touches = (it: T, day: string) => {
    const { allDay, timed } = dayItems([it], day, tz)
    return allDay.length + timed.length > 0
  }
  const hidden = all.filter((day) => !shown.includes(day))
  return {
    count: items.filter((it) => hidden.some((day) => touches(it, day)) && !shown.some((day) => touches(it, day))).length,
    weekend: hidden.length > 0 && hidden.every((day) => weekdayOf(day) >= 5),
  }
}

export function shiftDate(view: View, date: string, direction: -1 | 1): string {
  if (view === 'day') return addDays(date, direction)
  if (view === 'week') return addDays(date, 7 * direction)
  const d = parseDay(firstOfMonth(date))!
  return d.add({ months: direction }).toString()
}

/** Monday first, in the person's UI language (functions: read at render time). */
export const WEEKDAY_NAMES: ReadonlyArray<() => string> = [
  m.calendar_weekday_monday,
  m.calendar_weekday_tuesday,
  m.calendar_weekday_wednesday,
  m.calendar_weekday_thursday,
  m.calendar_weekday_friday,
  m.calendar_weekday_saturday,
  m.calendar_weekday_sunday,
]
/** "Mon" … "Sun" (a week's day heads). */
export const WEEKDAY_SHORT: ReadonlyArray<() => string> = [
  m.calendar_weekday_short_monday,
  m.calendar_weekday_short_tuesday,
  m.calendar_weekday_short_wednesday,
  m.calendar_weekday_short_thursday,
  m.calendar_weekday_short_friday,
  m.calendar_weekday_short_saturday,
  m.calendar_weekday_short_sunday,
]
/** "Mo" … "Su" (a month's column heads, the repeat days). */
export const WEEKDAY_MIN: ReadonlyArray<() => string> = [
  m.calendar_weekday_min_monday,
  m.calendar_weekday_min_tuesday,
  m.calendar_weekday_min_wednesday,
  m.calendar_weekday_min_thursday,
  m.calendar_weekday_min_friday,
  m.calendar_weekday_min_saturday,
  m.calendar_weekday_min_sunday,
]
export const MONTH_NAMES: ReadonlyArray<() => string> = [
  m.calendar_month_january,
  m.calendar_month_february,
  m.calendar_month_march,
  m.calendar_month_april,
  m.calendar_month_may,
  m.calendar_month_june,
  m.calendar_month_july,
  m.calendar_month_august,
  m.calendar_month_september,
  m.calendar_month_october,
  m.calendar_month_november,
  m.calendar_month_december,
]

const parts = (day: string) => ({ y: Number(day.slice(0, 4)), m: Number(day.slice(5, 7)), d: Number(day.slice(8, 10)) })
const dayMonth = (day: string) => m.calendar_day_month({ day: parts(day).d, month: MONTH_NAMES[parts(day).m - 1]() })

/** "Wednesday, 18 November 2026" — the day's full name. */
export function longDay(day: string): string {
  return m.calendar_long_day({
    weekday: WEEKDAY_NAMES[weekdayOf(day)](),
    day: parts(day).d,
    month: MONTH_NAMES[parts(day).m - 1](),
    year: parts(day).y,
  })
}

/** What the view shows, in words (a week: from its first to its last shown day). */
export function viewHeading(view: View, date: string, days: readonly string[] = viewDays(view, date)): string {
  if (view === 'day') return longDay(date)
  if (view === 'month') return m.calendar_month_year({ month: MONTH_NAMES[parts(date).m - 1](), year: parts(date).y })
  const [first, last] = [days[0], days[days.length - 1]]
  if (first === last) return longDay(first)
  const [a, b] = [parts(first), parts(last)]
  if (a.y !== b.y) return `${dayMonth(first)} ${a.y} – ${dayMonth(last)} ${b.y}`
  if (a.m !== b.m) return `${dayMonth(first)} – ${dayMonth(last)} ${b.y}`
  return `${m.calendar_day_only({ day: a.d })} – ${dayMonth(last)} ${b.y}`
}

/**
 * The ISO 8601 week of a day (Contribute 9ae58a4e): weeks run Monday to
 * Sunday and week 1 is the one with the year's first Thursday — so a week
 * belongs to the year its Thursday is in (2027-01-01 is week 53 of 2026).
 */
export function isoWeek(day: string): number {
  const thursday = parseDay(addDays(day, 3 - weekdayOf(day)))!
  const jan1 = Date.UTC(thursday.year, 0, 1)
  const dayOfYear = Math.round((Date.UTC(thursday.year, thursday.month - 1, thursday.day) - jan1) / 86_400_000)
  return Math.floor(dayOfYear / 7) + 1
}

/** The UTC range a view covers in a zone (for the load). */
export function viewRange(view: View, date: string, timeZone: string): { from: Date; to: Date; days: string[] } {
  const days = viewDays(view, date)
  return { from: dayStart(parseDay(days[0])!, timeZone), to: dayStart(parseDay(addDays(days.at(-1)!, 1))!, timeZone), days }
}

/**
 * A week on a phone shows fewer days side by side (Contribute a02c5126) and
 * pages through them: the first day of each page, the last flush with Sunday.
 */
export function weekPages(length: number, visible: number): number[] {
  const pages: number[] = []
  for (let i = 0; i < length; i += visible) pages.push(Math.min(i, length - visible))
  return [...new Set(pages)]
}

/**
 * The page a week opens on: always its first day — Monday, or the first work
 * day — whatever day today is (wish 7f900620: opening on today's page hid the
 * days before it). Paging forward reaches the rest.
 */
export function weekStart(length: number, visible: number): number {
  return weekPages(length, visible)[0] ?? 0
}

/** The next or previous page of a week; past its ends, the next or previous week. */
export function stepWeek(offset: number, length: number, visible: number, direction: -1 | 1): { offset: number } | { shift: -1 | 1 } {
  const pages = weekPages(length, visible)
  const next = pages.indexOf(offset) + direction
  return next < 0 || next >= pages.length ? { shift: direction } : { offset: pages[next] }
}

type Timed = { start: string; end: string; allDay: boolean }

function bounds(day: string, tz: string): { start: number; end: number } {
  return { start: dayStart(parseDay(day)!, tz).getTime(), end: dayStart(parseDay(addDays(day, 1))!, tz).getTime() }
}

/** The items that touch a day: all-day ones (and timed ones filling the whole day) apart from timed ones. */
export function dayItems<T extends Timed>(items: readonly T[], day: string, tz: string): { allDay: T[]; timed: T[] } {
  const b = bounds(day, tz)
  const out = { allDay: [] as T[], timed: [] as T[] }
  for (const it of items) {
    const s = Date.parse(it.start)
    const e = Date.parse(it.end)
    if (!(s < b.end && e > b.start)) continue
    if (it.allDay || (s <= b.start && e >= b.end)) out.allDay.push(it)
    else out.timed.push(it)
  }
  return out
}

export type Placed<T> = {
  item: T
  /** Minutes from the day's local midnight. */
  top: number
  height: number
  /** Overlapping events share the width: this one's column of `columns`. */
  column: number
  columns: number
}

/** Timed items on a day, in minutes, clipped to the day, overlapping ones side by side. */
export function placeTimed<T extends Timed>(items: readonly T[], day: string, tz: string): Placed<T>[] {
  const b = bounds(day, tz)
  const dayMinutes = Math.round((b.end - b.start) / 60_000)
  const placed = items
    .map((item) => {
      const s = Math.max(Date.parse(item.start), b.start)
      const e = Math.min(Date.parse(item.end), b.end)
      const top = Date.parse(item.start) <= b.start ? 0 : minutesOfDay(new Date(s), tz)
      const bottom = e >= b.end ? dayMinutes : top + Math.round((e - s) / 60_000)
      return { item, top, height: Math.max(bottom - top, 0), column: 0, columns: 1 }
    })
    .sort((x, y) => x.top - y.top || y.height - x.height)
  // Clusters of transitively overlapping items share their column count.
  let cluster: typeof placed = []
  let clusterEnd = -1
  const close = () => {
    const cols = Math.max(1, ...cluster.map((p) => p.column + 1))
    for (const p of cluster) p.columns = cols
    cluster = []
  }
  for (const p of placed) {
    if (cluster.length > 0 && p.top >= clusterEnd) close()
    const taken = new Set(cluster.filter((q) => q.top + q.height > p.top).map((q) => q.column))
    let col = 0
    while (taken.has(col)) col++
    p.column = col
    cluster.push(p)
    clusterEnd = Math.max(clusterEnd, p.top + p.height)
  }
  if (cluster.length > 0) close()
  return placed
}

/**
 * Wish ("show upcoming in black, grey out the past"): an occurrence is over once its end has
 * passed — a pure time comparison with now, nothing else. One that is running still counts as
 * coming up.
 */
export function isOver(item: { end: string }, now: number): boolean {
  return Date.parse(item.end) <= now
}
