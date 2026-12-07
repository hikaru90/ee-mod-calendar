import { CalendarDateTime } from '@internationalized/date'
import { formatRrule, parseRrule, RecurrenceError } from './recurrence'
import { addDays, dayStart, isTimeZone, parseDay, wallToInstant, weekdayOf } from './time'
import { CALENDAR_LIMITS } from './types'

/**
 * Reading a calendar invitation (RFC 5545 + iTIP RFC 5546): the text/calendar
 * part of a mail → what it invites to. Structure only: METHOD and properties,
 * never words of the mail. Pure. Anything malformed throws IcsError.
 */

export class IcsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IcsError'
  }
}

export type Invitation = {
  kind: 'request' | 'cancel'
  uid: string
  /** One instance of a series (RECURRENCE-ID as an instant); '' = the event or the whole series. */
  recurrenceId: string
  sequence: number
  /** SUMMARY, or '' without one. */
  title: string
  organizer: { email: string; name: string | null }
  location: string | null
  startsAt: Date
  endsAt: Date
  allDay: boolean
  timeZone: string
  /** RRULE: in Calendar's canonical form when it can be expanded, else as sent. */
  rrule: string | null
  /** Calendar can hold it as it is (a rule it expands, no exceptions, a real span). */
  holdable: boolean
}

type Line = { name: string; params: Map<string, string>; value: string }
type Component = { name: string; lines: Line[]; children: Component[] }

/** `NAME;PARAM=value;PARAM="quo;ted":value`. */
function contentLine(text: string): Line {
  let quoted = false
  const cuts: number[] = []
  let colon = -1
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') quoted = !quoted
    else if (!quoted && ch === ';') cuts.push(i)
    else if (!quoted && ch === ':') {
      colon = i
      break
    }
  }
  if (colon < 0) throw new IcsError('a calendar line has no value')
  const pieces = [...cuts, colon].map((end, i) => text.slice(i === 0 ? 0 : cuts[i - 1] + 1, end))
  const params = new Map<string, string>()
  for (const piece of pieces.slice(1)) {
    const eq = piece.indexOf('=')
    if (eq > 0) params.set(piece.slice(0, eq).toUpperCase(), piece.slice(eq + 1).replace(/^"(.*)"$/, '$1'))
  }
  return { name: pieces[0].toUpperCase(), params, value: text.slice(colon + 1) }
}

function parse(ics: string): Component {
  const root: Component = { name: '', lines: [], children: [] }
  const stack = [root]
  for (const raw of ics.replace(/^\uFEFF/, '').replace(/\r?\n[ \t]/g, '').split(/\r?\n/)) {
    if (raw.trim() === '') continue
    const line = contentLine(raw)
    const top = stack[stack.length - 1]
    if (line.name === 'BEGIN') {
      const child = { name: line.value.trim().toUpperCase(), lines: [], children: [] }
      top.children.push(child)
      stack.push(child)
    } else if (line.name === 'END') {
      if (stack.length === 1 || top.name !== line.value.trim().toUpperCase()) throw new IcsError(`END:${line.value} closes nothing`)
      stack.pop()
    } else top.lines.push(line)
  }
  if (stack.length !== 1) throw new IcsError(`${stack[stack.length - 1].name} is not closed`)
  return root
}

const find = (c: Component, name: string): Line | undefined => c.lines.find((l) => l.name === name)
const children = (c: Component, name: string): Component[] => c.children.filter((x) => x.name === name)
const unescape = (value: string) => value.replace(/\\([\\;,nN])/g, (_, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch))
const oneLine = (value: string, max: number) => unescape(value).replace(/\s+/g, ' ').trim().slice(0, max)

function wallOf(value: string): CalendarDateTime {
  const x = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(value)
  const day = x && parseDay(`${x[1]}-${x[2]}-${x[3]}`)
  if (!x || !day || Number(x[4]) > 23 || Number(x[5]) > 59 || Number(x[6]) > 60) throw new IcsError(`not a time: ${value}`)
  return new CalendarDateTime(day.year, day.month, day.day, Number(x[4]), Number(x[5]), Math.min(Number(x[6]), 59))
}

const utcMs = (w: CalendarDateTime) => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second)

function offsetMs(value: string): number {
  const x = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value.trim())
  if (!x) throw new IcsError(`not a UTC offset: ${value}`)
  return (x[1] === '-' ? -1 : 1) * (Number(x[2]) * 3600 + Number(x[3]) * 60 + Number(x[4] ?? 0)) * 1000
}

/** When a VTIMEZONE observance last began at or before a wall time (both as wall milliseconds); null = not yet. */
function onsetBefore(observance: Component, at: CalendarDateTime): number | null {
  const start = find(observance, 'DTSTART')
  if (!start) throw new IcsError('a time zone rule has no DTSTART')
  const first = wallOf(start.value)
  const firstMs = utcMs(first)
  if (firstMs > utcMs(at)) return null
  const rule = find(observance, 'RRULE')
  if (!rule) return firstMs
  const parts = new Map(rule.value.split(';').map((p) => p.toUpperCase().split('=') as [string, string]))
  const byDay = /^([+-]?\d)(MO|TU|WE|TH|FR|SA|SU)$/.exec(parts.get('BYDAY') ?? '')
  const month = Number(parts.get('BYMONTH'))
  if (parts.get('FREQ') !== 'YEARLY' || !byDay || !(month >= 1 && month <= 12)) throw new IcsError(`a time zone rule can't be read: ${rule.value}`)
  const until = parts.get('UNTIL')
  const untilMs = until === undefined ? Infinity : utcMs(wallOf(/^\d{8}$/.test(until) ? `${until}T235959` : until.replace(/Z$/, '')))
  const nth = Number(byDay[1])
  const weekday = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'].indexOf(byDay[2])
  const onset = (year: number): number => {
    const firstDay = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
    const firstHit = 1 + ((weekday - weekdayOf(firstDay) + 7) % 7)
    const hits = [0, 1, 2, 3, 4].map((w) => firstHit + 7 * w).filter((d) => d <= last)
    const day = nth > 0 ? hits[nth - 1] : hits[hits.length + nth]
    if (day === undefined) throw new IcsError(`a time zone rule names no day: ${rule.value}`)
    return Date.UTC(year, month - 1, day, first.hour, first.minute, first.second)
  }
  for (let year = at.year; year >= Math.max(first.year, at.year - 200); year--) {
    const ms = onset(year)
    if (ms <= utcMs(at) && ms >= firstMs && ms <= untilMs) return ms
    if (ms < firstMs) break
  }
  return firstMs
}

/** A wall time in a zone the calendar itself defines (Outlook's "W. Europe Standard Time"). */
function viaVtimezone(zone: Component, wall: CalendarDateTime): Date {
  const observances = [...children(zone, 'STANDARD'), ...children(zone, 'DAYLIGHT')]
  if (observances.length === 0) throw new IcsError('a time zone has no rules')
  const begun = observances
    .map((o) => ({ o, onset: onsetBefore(o, wall) }))
    .filter((x): x is { o: Component; onset: number } => x.onset !== null)
    .sort((a, b) => b.onset - a.onset)
  const to = begun[0] && find(begun[0].o, 'TZOFFSETTO')
  if (!to) throw new IcsError('a time zone has no offset for the time')
  return new Date(utcMs(wall) - offsetMs(to.value))
}

type Moment = { at: Date; day: string | null; zone: string | null }

/** `zone`: the IANA zone it is given in; null when the calendar only defines its own. */
function moment(line: Line, calendar: Component, reader: string): Moment {
  const value = line.value.trim()
  const date = /^(\d{4})(\d{2})(\d{2})$/.exec(value)
  if (date) {
    const day = parseDay(`${date[1]}-${date[2]}-${date[3]}`)
    if (!day) throw new IcsError(`not a day: ${value}`)
    return { at: dayStart(day, reader), day: day.toString(), zone: reader }
  }
  if (value.endsWith('Z')) return { at: new Date(utcMs(wallOf(value.slice(0, -1)))), day: null, zone: 'UTC' }
  const wall = wallOf(value)
  const tzid = line.params.get('TZID')
  if (tzid === undefined) return { at: wallToInstant(wall, reader), day: null, zone: reader }
  if (isTimeZone(tzid)) return { at: wallToInstant(wall, tzid), day: null, zone: tzid }
  const zone = children(calendar, 'VTIMEZONE').find((z) => find(z, 'TZID')?.value === tzid)
  if (!zone) throw new IcsError(`unknown time zone ${tzid}`)
  return { at: viaVtimezone(zone, wall), day: null, zone: null }
}

function durationMs(value: string): number {
  const x = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim())
  if (!x) throw new IcsError(`not a duration: ${value}`)
  const [w, d, h, mi, s] = x.slice(1).map((n) => Number(n ?? 0))
  return ((((w * 7 + d) * 24 + h) * 60 + mi) * 60 + s) * 1000
}

/** The rule Calendar can expand, else null (the week start only matters for every-n-weeks rules). */
function canonicalRule(raw: string): string | null {
  const interval = /(?:^|;)INTERVAL=(\d+)/i.exec(raw)
  const text = interval === null || interval[1] === '1' ? raw.replace(/;?WKST=[A-Z]{2}/i, '').replace(/^;/, '') : raw
  try {
    return formatRrule(parseRrule(text))
  } catch (err) {
    if (err instanceof RecurrenceError) return null
    throw err
  }
}

/**
 * The invitation (METHOD:REQUEST) or cancellation (METHOD:CANCEL) in a
 * text/calendar part; null for any other method (an answer, a published
 * calendar). `reader`: the reader's own zone, for all-day and zone-less times.
 */
export function readInvitation(ics: string, reader: string): Invitation | null {
  const calendar = children(parse(ics), 'VCALENDAR')[0]
  if (!calendar) throw new IcsError('no VCALENDAR')
  const method = find(calendar, 'METHOD')?.value.trim().toUpperCase()
  if (method !== 'REQUEST' && method !== 'CANCEL') return null
  const events = children(calendar, 'VEVENT')
  const event = events.find((e) => !find(e, 'RECURRENCE-ID')) ?? events[0]
  // Invitations to anything but an event (a task, a free/busy request) are not Calendar's.
  if (!event) return null
  const need = (name: string): Line => {
    const line = find(event, name)
    if (!line) throw new IcsError(`the event has no ${name}`)
    return line
  }
  const uid = need('UID').value.trim()
  if (uid === '') throw new IcsError('the event has an empty UID')
  const organizer = need('ORGANIZER')
  const email = organizer.value.trim().replace(/^mailto:/i, '').toLowerCase()
  const sequenceText = find(event, 'SEQUENCE')?.value.trim() ?? '0'
  if (!/^\d{1,9}$/.test(sequenceText)) throw new IcsError(`not a SEQUENCE: ${sequenceText}`)

  const start = moment(need('DTSTART'), calendar, reader)
  const allDay = start.day !== null
  const endLine = find(event, 'DTEND')
  const duration = find(event, 'DURATION')
  let endsAt = start.at
  if (endLine) endsAt = moment(endLine, calendar, reader).at
  else if (duration && start.day !== null) endsAt = dayStart(parseDay(addDays(start.day, Math.round(durationMs(duration.value) / 86_400_000)))!, reader)
  else if (duration) endsAt = new Date(start.at.getTime() + durationMs(duration.value))
  else if (start.day !== null) endsAt = dayStart(parseDay(addDays(start.day, 1))!, reader)
  if (endsAt < start.at) throw new IcsError('the event ends before it starts')

  const rawRule = find(event, 'RRULE')?.value.trim() ?? null
  const rule = rawRule === null ? null : canonicalRule(rawRule)
  const exceptions = events.length > 1 || event.lines.some((l) => l.name === 'EXDATE' || l.name === 'RDATE')
  const rid = find(event, 'RECURRENCE-ID')
  const location = oneLine(find(event, 'LOCATION')?.value ?? '', CALENDAR_LIMITS.location)
  return {
    kind: method === 'CANCEL' || find(event, 'STATUS')?.value.trim().toUpperCase() === 'CANCELLED' ? 'cancel' : 'request',
    uid,
    recurrenceId: rid ? moment(rid, calendar, reader).at.toISOString() : '',
    sequence: Number(sequenceText),
    title: oneLine(find(event, 'SUMMARY')?.value ?? '', CALENDAR_LIMITS.title),
    organizer: { email, name: organizer.params.get('CN')?.trim().slice(0, CALENDAR_LIMITS.attendeeName) || null },
    location: location === '' ? null : location,
    startsAt: start.at,
    endsAt,
    allDay,
    // A series keeps the zone it repeats in; a single event shows in the reader's.
    timeZone: rawRule === null ? reader : (start.zone ?? reader),
    rrule: rule ?? rawRule,
    // A series in a zone only the mail defines would drift at clock changes: not held.
    holdable: endsAt > start.at && (rawRule === null || (rule !== null && !exceptions && start.zone !== null)),
  }
}
