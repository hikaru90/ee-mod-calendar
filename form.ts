import type { ParsedEvent } from './event-parse'
import type { EventInput } from './service'
import type { OccurrenceDto, ProposalDto, Rsvp, Visibility } from './types'
import { CalendarError } from './errors'
import { formatRrule, parseRrule, WEEKDAYS, type Freq, type Recurrence, type Weekday } from './recurrence'
import { localSpan, localOf, parseWall } from './time'

/**
 * The event dialog's data (pure; server and browser): what it starts with
 * (a draft), the repeat choices ↔ RRULE, and its posted form → the service's
 * EventInput. Validation is the service's; this only maps fields.
 */

export type RepeatForm = {
  freq: 'none' | Freq
  interval: number
  /** Weekly: the days (none = the start's weekday). */
  days: Weekday[]
  end: 'never' | 'on' | 'after'
  /** `YYYY-MM-DD`, for end = on. */
  until: string
  /** For end = after. */
  count: number
  /** A rule the dialog doesn't build (e.g. from a synced calendar): kept as it is unless the person picks another. */
  custom: string | null
  /**
   * Monthly (wish 0dcca583): on the start's weekday ("the 2nd Tuesday", BYDAY=2TU; a start after
   * the 28th is "the last Tuesday", -1TU) — the default, so a series stays on working days — or on
   * the start's day of the month ("day 14", BYMONTHDAY=14).
   */
  monthlyBy: 'weekday' | 'day'
}

export const NO_REPEAT: RepeatForm = { freq: 'none', interval: 1, days: [], end: 'never', until: '', count: 10, custom: null, monthlyBy: 'weekday' }

/** The nth weekday a day is in its month (`YYYY-MM-DD`): 1..4, or -1 (the last) after the 28th. */
export function monthlyWeekdayOf(day: string): { nth: number; day: Weekday } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) throw new CalendarError('invalid', 'calendar_err_not_a_day', { got: JSON.stringify(day) })
  const date = Number(m[3])
  const weekday = WEEKDAYS[(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, date)).getUTCDay() + 6) % 7]
  return { nth: date > 28 ? -1 : Math.ceil(date / 7), day: weekday }
}

export function repeatFromRrule(rrule: string | null): RepeatForm {
  if (!rrule) return { ...NO_REPEAT }
  const r = parseRrule(rrule)
  const form: RepeatForm = {
    freq: r.freq,
    interval: r.interval,
    days: [...(r.byDay ?? [])],
    end: r.count !== undefined ? 'after' : r.until ? 'on' : 'never',
    until: r.until?.kind === 'day' ? r.until.day : r.until ? r.until.at.toISOString().slice(0, 10) : '',
    count: r.count ?? NO_REPEAT.count,
    custom: null,
    monthlyBy: r.freq === 'MONTHLY' && r.byNthDay === undefined ? 'day' : 'weekday',
  }
  // A monthly rule on a weekday or a (positive) day of the month is the dialog's own; the start day sets which.
  const builds = (r.byMonthDay === undefined || r.byMonthDay > 0) && r.until?.kind !== 'instant'
  return builds ? form : { ...form, custom: formatRrule(r) }
}

/** `startDay` (`YYYY-MM-DD`, the event's first day) anchors a monthly rule: its weekday or its day of the month. */
export function repeatToRrule(form: RepeatForm, startDay: string): string | null {
  if (form.custom) return form.custom
  if (form.freq === 'none') return null
  const r: Recurrence = { freq: form.freq, interval: form.interval }
  if (form.freq === 'WEEKLY' && form.days.length > 0) r.byDay = WEEKDAYS.filter((d) => form.days.includes(d))
  if (form.freq === 'MONTHLY') {
    if (form.monthlyBy === 'weekday') r.byNthDay = monthlyWeekdayOf(startDay)
    else r.byMonthDay = Number(startDay.slice(8, 10))
  }
  if (form.end === 'on') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.until)) throw new CalendarError('invalid', 'calendar_err_repeat_until')
    r.until = { kind: 'day', day: form.until }
  }
  if (form.end === 'after') {
    if (!Number.isInteger(form.count) || form.count < 1) throw new CalendarError('invalid', 'calendar_err_repeat_count')
    r.count = form.count
  }
  return formatRrule(r)
}

/** What the dialog starts with. */
export type EventDraft = {
  /** The event to change (a series for one of its instances); null = a new event. */
  id: string | null
  /** An instance of a series: its start (offered: this event / all events). */
  occurrenceStart: string | null
  inSeries: boolean
  canEdit: boolean
  ownerName: string | null
  title: string
  allDay: boolean
  startDay: string
  startTime: string
  endDay: string
  endTime: string
  /** The series' own first time (shown when "all events" is picked). */
  series: { startDay: string; startTime: string; endDay: string; endTime: string } | null
  timeZone: string
  location: string
  notes: string
  visibility: Visibility
  repeat: RepeatForm
  guests: string[]
  /** Every guest's name, for the read-only view. */
  guestLabels: string[]
  /** Each guest's answer, in guestLabels' order (wish 17cd2907: the organiser sees who comes). */
  guestRsvps: Rsvp[]
  /** The viewer's own answer when a colleague invited them (Accept / Maybe / Decline); null otherwise. */
  myResponse: Rsvp | null
  externalGuests: Array<{ email: string; name: string | null }>
  /** An appointment found in mail (K7): Save accepts it (the event + the invitation). */
  proposalId: string | null
  /** The event's video call (K3): where to join it; null without one (and for a new event). */
  callId: string | null
  joinUrl: string | null
  /** When this occurrence ends (UTC instant); null for a new event. After it, its call's summary and transcript show. */
  ends: string | null
}

function plusHour(day: string, time: string): { day: string; time: string } {
  const wall = parseWall(`${day}T${time}`)
  if (!wall) throw new Error(`not a wall time: ${day} ${time}`)
  const next = wall.add({ hours: 1 })
  const pad = (n: number) => String(n).padStart(2, '0')
  return { day: next.toString().slice(0, 10), time: `${pad(next.hour)}:${pad(next.minute)}` }
}

/**
 * The dialog's new start keeps the event's length (owner 2026-12-19, Google Calendar's way): the end
 * moves by as much as the start did. Null when either time isn't a whole wall time yet (half typed).
 */
export function movedEnd(
  before: { startDay: string; startTime: string; endDay: string; endTime: string },
  startDay: string,
  startTime: string,
): { endDay: string; endTime: string } | null {
  const from = parseWall(`${before.startDay}T${before.startTime}`)
  const to = parseWall(`${before.endDay}T${before.endTime}`)
  const next = parseWall(`${startDay}T${startTime}`)
  if (!from || !to || !next) return null
  const minutes = Math.max(0, Math.round((to.toDate('UTC').getTime() - from.toDate('UTC').getTime()) / 60_000))
  const end = next.add({ minutes })
  const pad = (n: number) => String(n).padStart(2, '0')
  return { endDay: end.toString().slice(0, 10), endTime: `${pad(end.hour)}:${pad(end.minute)}` }
}

export function newDraft(at: { day: string; time: string | null; timeZone: string; visibility: Visibility }): EventDraft {
  const startTime = at.time ?? '09:00'
  const end = plusHour(at.day, startTime)
  return {
    id: null,
    occurrenceStart: null,
    inSeries: false,
    canEdit: true,
    ownerName: null,
    title: '',
    allDay: false,
    startDay: at.day,
    startTime,
    endDay: end.day,
    endTime: end.time,
    series: null,
    timeZone: at.timeZone,
    location: '',
    notes: '',
    visibility: at.visibility,
    repeat: { ...NO_REPEAT },
    guests: [],
    guestLabels: [],
    guestRsvps: [],
    myResponse: null,
    externalGuests: [],
    proposalId: null,
    callId: null,
    joinUrl: null,
    ends: null,
  }
}

function parts(span: { start: string; end: string }, allDay: boolean) {
  if (allDay) return { startDay: span.start, startTime: '09:00', endDay: span.end, endTime: '10:00' }
  return { startDay: span.start.slice(0, 10), startTime: span.start.slice(11), endDay: span.end.slice(0, 10), endTime: span.end.slice(11) }
}

/** The draft for an occurrence the person sees in full. */
export function editDraft(occ: OccurrenceDto): EventDraft {
  const e = occ.event
  if (!e) throw new Error('editDraft needs an occurrence seen in full')
  const inSeries = e.rrule !== null
  const instance = parts(localSpan(occ.start, occ.end, e.timeZone, e.allDay), e.allDay)
  return {
    id: e.id,
    occurrenceStart: inSeries ? occ.occurrenceStart : null,
    inSeries,
    canEdit: e.canEdit,
    ownerName: e.ownerName,
    title: e.title,
    allDay: e.allDay,
    ...instance,
    series: inSeries ? parts({ start: e.localStart, end: e.localEnd }, e.allDay) : null,
    timeZone: e.timeZone,
    location: e.location ?? '',
    notes: e.notes ?? '',
    visibility: e.visibility,
    repeat: repeatFromRrule(e.rrule),
    guests: e.attendees.filter((a) => a.memberId !== null).map((a) => a.memberId!),
    guestLabels: e.attendees.map((a) => a.name),
    guestRsvps: e.attendees.map((a) => a.rsvp),
    myResponse: e.myResponse,
    externalGuests: e.attendees.filter((a) => a.email !== null).map((a) => ({ email: a.email!, name: a.name === a.email ? null : a.name })),
    proposalId: null,
    callId: e.callId,
    joinUrl: e.joinUrl,
    ends: occ.end,
  }
}

/**
 * The dialog for an appointment found in mail (Edit): prefilled as Accept
 * would create it — the call's link as the place (or in the notes beside a
 * place), the people from the mail as guests outside the company.
 */
export function proposalDraft(p: ProposalDto, visibility: Visibility): EventDraft {
  return {
    ...newDraft({ day: p.localStart.slice(0, 10), time: p.allDay ? null : p.localStart.slice(11), timeZone: p.timeZone, visibility }),
    ...parts({ start: p.localStart, end: p.localEnd }, p.allDay),
    title: p.title,
    allDay: p.allDay,
    repeat: repeatFromRrule(p.rrule),
    location: p.location ?? p.call ?? '',
    notes: p.location && p.call ? p.call : '',
    externalGuests: p.attendees.map((g) => ({ email: g.email, name: g.name })),
    proposalId: p.id,
  }
}

const text = (form: FormData, key: string): string => {
  const v = form.get(key)
  return typeof v === 'string' ? v : ''
}
const all = (form: FormData, key: string): string[] => form.getAll(key).filter((v): v is string => typeof v === 'string')

/** The posted dialog → which event (and instance), the service input, and whether it should carry our video call (and had one). */
export function eventFormInput(form: FormData): {
  id: string | null
  occurrenceStart: string | null
  proposalId: string | null
  /** "Video call in our workspace" ticked. Another provider's link goes in the location. */
  withCall: boolean
  /** The saved event had our call when the dialog opened (Save then keeps, or with withCall off removes, it). */
  hadCall: boolean
  /** With a new video call: its agenda (itinerary) as the dialog's agenda field sent it (JSON of the kit's agendaInput); [] when none. */
  agenda: Array<{ title: string; plannedMinutes: number | null }>
  input: EventInput
} {
  const allDay = form.get('allDay') === 'on'
  const one = text(form, 'scope') === 'one'
  const input: EventInput = {
    title: text(form, 'title'),
    allDay,
    start: allDay ? text(form, 'startDay') : `${text(form, 'startDay')}T${text(form, 'startTime')}`,
    end: allDay ? text(form, 'endDay') : `${text(form, 'endDay')}T${text(form, 'endTime')}`,
    timeZone: text(form, 'timeZone'),
    location: text(form, 'location'),
    notes: text(form, 'notes'),
    visibility: text(form, 'visibility'),
  }
  if (!one) {
    const freq = text(form, 'repeat')
    const repeat: RepeatForm = {
      freq: (freq === '' ? 'none' : freq) as RepeatForm['freq'],
      interval: Number(text(form, 'repeatInterval') || '1'),
      days: all(form, 'repeatDay') as Weekday[],
      end: (text(form, 'repeatEnd') || 'never') as RepeatForm['end'],
      until: text(form, 'repeatUntil'),
      count: Number(text(form, 'repeatCount') || '0'),
      custom: freq === 'custom' ? text(form, 'repeatCustom') : null,
      monthlyBy: text(form, 'repeatMonthlyBy') === 'day' ? 'day' : 'weekday',
    }
    input.rrule = repeatToRrule(repeat, text(form, 'startDay'))
    const emails = all(form, 'guestEmail')
    const names = all(form, 'guestEmailName')
    input.attendees = [
      ...all(form, 'guest').map((memberId) => ({ memberId })),
      ...emails.map((email, i) => (names[i] ? { email, name: names[i] } : { email })),
    ]
  }
  const id = text(form, 'id')
  const proposalId = text(form, 'proposalId')
  return {
    id: id === '' ? null : id,
    occurrenceStart: one ? text(form, 'occurrenceStart') : null,
    proposalId: proposalId === '' ? null : proposalId,
    withCall: form.get('withCall') === 'on',
    hadCall: form.get('hadCall') === 'on',
    agenda: agendaOf(text(form, 'agenda')),
    input,
  }
}

/** The dialog's agenda field (JSON of agendaInput's points); the tool and Calls check each point. */
function agendaOf(raw: string): Array<{ title: string; plannedMinutes: number | null }> {
  if (raw.trim() === '') return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new CalendarError('invalid', 'calendar_err_agenda_unreadable')
  }
  if (!Array.isArray(parsed)) throw new CalendarError('invalid', 'calendar_err_agenda_list')
  return parsed as Array<{ title: string; plannedMinutes: number | null }>
}

/** Today in a zone (`YYYY-MM-DD`). */
export function todayIn(timeZone: string, at: Date = new Date()): string {
  return localOf(at, timeZone).day
}

/** The new-event dialog's editable fields (what "Describe the event" fills in). */
export type DialogFields = {
  title: string
  allDay: boolean
  startDay: string
  startTime: string
  endDay: string
  endTime: string
  location: string
  visibility: Visibility
  /** The repeat select: none, a Freq, or custom. */
  repeatChoice: string
  repeat: RepeatForm
  guests: string[]
  external: Array<{ email: string; name: string | null }>
  withCall: boolean
}

/**
 * calendar.event_parse's answer over the dialog's fields (wish baf740d2): what was said replaces
 * what the dialog had, what was not said (null, no repeat, no visibility) keeps it; guests are
 * added to the ones already picked. The person reviews and edits it all before Save.
 */
export function applyParsed(cur: DialogFields, p: ParsedEvent): DialogFields {
  const next: DialogFields = { ...cur, repeat: { ...cur.repeat, days: [...cur.repeat.days] }, guests: [...cur.guests], external: [...cur.external] }
  if (p.title !== null) next.title = p.title
  if (p.location !== null) next.location = p.location
  if (p.visibility !== null) next.visibility = p.visibility
  if (p.withCall) next.withCall = true
  const length = next.startDay === next.endDay ? 0 : null
  if (p.day !== null) {
    next.startDay = p.day
    if (length === 0) next.endDay = p.day
  }
  if (p.allDay) {
    next.allDay = true
    next.endDay = p.endDay ?? next.startDay
  } else if (p.startTime !== null && p.endTime !== null && p.endDay !== null) {
    next.allDay = false
    next.startTime = p.startTime
    next.endTime = p.endTime
    next.endDay = p.endDay
  }
  if (next.endDay < next.startDay) next.endDay = next.startDay
  if (p.repeat.freq !== 'none') {
    next.repeatChoice = p.repeat.freq
    next.repeat = { ...next.repeat, freq: p.repeat.freq, interval: p.repeat.interval, days: [...p.repeat.days], custom: null }
  }
  for (const g of p.guests) if (!next.guests.includes(g)) next.guests.push(g)
  for (const g of p.externalGuests) {
    if (!next.external.some((x) => x.email.toLowerCase() === g.email.toLowerCase())) next.external.push({ email: g.email, name: g.name })
  }
  return next
}
