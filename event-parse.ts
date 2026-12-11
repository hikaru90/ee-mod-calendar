import { decisionsOf, type DecisionKindSpecFull } from 'eigen-sdk/official'
import { calendarContext } from './context'
import {
  calendarEventCall,
  calendarEventDay,
  calendarEventEndHour,
  calendarEventGuest,
  calendarEventQuarter,
  calendarEventRepeat,
  calendarEventSpan,
  calendarEventStartHour,
  calendarEventVisibility,
  type EventGuestInput,
  type EventQuarterInput,
  type EventSpanInput,
  type EventTextInput,
  type QuarterChoice,
  type RepeatChoice,
} from './decision-kinds'
import { CalendarError } from './errors'
import { WEEKDAYS, type Freq, type Weekday } from './recurrence'
import { addDays, isTimeZone, localOf, parseDay, weekdayOf } from './time'
import type { Visibility } from './types'

/**
 * Describe an event (wish baf740d2): what a person said or typed → the event dialog's fields.
 * Jev decides every field (decision-kinds.ts); this file only lays out each closed set from
 * structure — the next days of the calendar, the hours and quarters, the people the person may
 * invite, the contiguous word spans of the text (split on whitespace) — and assembles the
 * answers. No model writes text and no rule reads meaning.
 *
 * Round 1 (in parallel): the day (a batch over the next days), the start hour, the end hour, the
 * repetition, the visibility, a call, the guests (batches over the people) and the title / place
 * (batches over the spans). Round 2: the start and end quarter, once their hours are known.
 */

export const EVENT_PARSE_LIMITS = {
  /** Characters of the description. */
  text: 300,
  /** Words of it the spans are made from. */
  words: 30,
  /** The longest span, in words. */
  spanWords: 6,
  /** Days from today the day is picked from (today included). */
  days: 60,
  /** Questions per Jev call for the batches. */
  perCall: 60,
} as const

/** Jev's answer to one question: its choice and its distribution over the closed set. */
/** One of calendar's decision kinds (decision-kinds.ts), whatever its input and choices. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyDecisionKind = DecisionKindSpecFull<any, string>

export type EventPick = { choice: string; distribution: Record<string, number> }

/** Asks Jev (live: decide / decideMany, enforced, billed to `requestedBy`). */
export type EventDecide = {
  one(kind: AnyDecisionKind, input: EventTextInput, requestedBy: string): Promise<EventPick>
  many(kind: AnyDecisionKind, inputs: readonly EventTextInput[], requestedBy: string): Promise<EventPick[]>
}

export type EventParseDeps = {
  decide: EventDecide
  /** The colleagues the person may invite (not the person). */
  members: () => Promise<Array<{ id: string; name: string }>>
  /** The contacts the person may see, with an address (none when Contacts is off). */
  contacts: () => Promise<Array<{ name: string; email: string }>>
  now: () => Date
}

export type ParsedRepeat = { freq: 'none' | Freq; interval: number; days: Weekday[] }

/** The dialog's fields as Jev filled them; null = not said (the dialog keeps what it has). */
export type ParsedEvent = {
  title: string | null
  location: string | null
  /** `YYYY-MM-DD`: the (first) day. */
  day: string | null
  allDay: boolean
  /** `HH:mm`; null when no time is said (or all day). */
  startTime: string | null
  endDay: string | null
  endTime: string | null
  repeat: ParsedRepeat
  visibility: Visibility | null
  withCall: boolean
  /** Member ids. */
  guests: string[]
  externalGuests: Array<{ email: string; name: string }>
}

const pad = (n: number) => String(n).padStart(2, '0')
const WEEKDAY_WORDS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const MONTH_WORDS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function dayWords(day: string): string {
  const d = parseDay(day)!
  return `${WEEKDAY_WORDS[weekdayOf(day)]}, ${d.day} ${MONTH_WORDS[d.month - 1]} ${d.year}`
}

/** "Tuesday, 8 December 2026 — in 4 days, next week": the calendar's own facts about a day. */
export function dayLabel(day: string, today: string, offset: number): string {
  const weeks = Math.floor((offset + weekdayOf(today)) / 7)
  const rel = offset === 0 ? 'today' : offset === 1 ? 'tomorrow' : `in ${offset} days`
  const week = weeks === 0 ? 'this week' : weeks === 1 ? 'next week' : `in ${weeks} weeks`
  return `${dayWords(day)} — ${rel}, ${week}`
}

/** The contiguous word spans of a text (whitespace-separated words, edge punctuation trimmed). */
export function textSpans(text: string): Array<{ span: string; at: number; words: number }> {
  const words = text
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter((w) => w !== '')
    .slice(0, EVENT_PARSE_LIMITS.words)
  const out: Array<{ span: string; at: number; words: number }> = []
  for (let at = 0; at < words.length; at++) {
    for (let n = 1; n <= EVENT_PARSE_LIMITS.spanWords && at + n <= words.length; n++) {
      out.push({ span: words.slice(at, at + n).join(' '), at, words: n })
    }
  }
  return out
}

const chunks = <T>(all: readonly T[]): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < all.length; i += EVENT_PARSE_LIMITS.perCall) out.push(all.slice(i, i + EVENT_PARSE_LIMITS.perCall))
  return out
}

async function askMany(decide: EventDecide, kind: AnyDecisionKind, inputs: readonly EventTextInput[], who: string): Promise<EventPick[]> {
  if (inputs.length === 0) return []
  return (await Promise.all(chunks(inputs).map((c) => decide.many(kind, c, who)))).flat()
}

/** The candidate Jev chose `choice` for with the most confidence, or null. */
function best<T>(candidates: readonly T[], picks: readonly EventPick[], choice: string): T | null {
  let top: { at: number; p: number } | null = null
  picks.forEach((pick, at) => {
    if (pick.choice !== choice) return
    const p = pick.distribution[choice] ?? 0
    if (!top || p > top.p) top = { at, p }
  })
  return top === null ? null : candidates[(top as { at: number }).at]!
}

const hourOf = (choice: string): number | null => (/^h\d\d$/.test(choice) ? Number(choice.slice(1)) : null)
const MINUTES: Record<QuarterChoice, number> = { m00: 0, m15: 15, m30: 30, m45: 45 }

function repeatOf(choice: RepeatChoice, day: string): ParsedRepeat {
  const weekday = WEEKDAYS[weekdayOf(day)]!
  switch (choice) {
    case 'none':
      return { freq: 'none', interval: 1, days: [] }
    case 'daily':
      return { freq: 'DAILY', interval: 1, days: [] }
    case 'weekdays':
      return { freq: 'WEEKLY', interval: 1, days: ['MO', 'TU', 'WE', 'TH', 'FR'] }
    case 'weekly':
      return { freq: 'WEEKLY', interval: 1, days: [weekday] }
    case 'every_two_weeks':
      return { freq: 'WEEKLY', interval: 2, days: [weekday] }
    case 'monthly':
      return { freq: 'MONTHLY', interval: 1, days: [] }
    case 'yearly':
      return { freq: 'YEARLY', interval: 1, days: [] }
  }
}

export async function parseEventText(
  deps: EventParseDeps,
  userId: string,
  request: { text: string; timeZone: string },
): Promise<ParsedEvent> {
  const text = request.text.trim()
  if (text === '') throw new CalendarError('invalid', 'Describe the event first, e.g. "next Tuesday from 2 to 3, lunch with Ana".')
  if (text.length > EVENT_PARSE_LIMITS.text) throw new CalendarError('invalid', `Keep the description under ${EVENT_PARSE_LIMITS.text} characters.`)
  if (!isTimeZone(request.timeZone)) throw new CalendarError('invalid', `Not a time zone: ${JSON.stringify(request.timeZone)}.`)

  const local = localOf(deps.now(), request.timeZone)
  const today = local.day
  const base: EventTextInput = { userId, text, now: `${dayWords(today)}, ${local.time} (${request.timeZone})` }
  const { decide } = deps

  const days = Array.from({ length: EVENT_PARSE_LIMITS.days }, (_, n) => ({ day: addDays(today, n), label: dayLabel(addDays(today, n), today, n) }))
  const [members, contacts] = await Promise.all([deps.members(), deps.contacts()])
  const memberIds = new Set(members.map((m) => m.id))
  const people: Array<{ key: string; label: string; member: string | null; email: string | null; name: string }> = [
    ...members.map((m) => ({ key: `member:${m.id}`, label: `${m.name} (a colleague)`, member: m.id, email: null, name: m.name })),
    ...contacts
      .filter((c, i, all) => all.findIndex((x) => x.email.toLowerCase() === c.email.toLowerCase()) === i)
      .map((c) => ({ key: `contact:${c.email.toLowerCase()}`, label: `${c.name} <${c.email}> (a contact)`, member: null, email: c.email, name: c.name })),
  ]
  const spans = textSpans(text)

  const [dayPicks, startPick, endPick, repeatPick, visibilityPick, callPick, guestPicks, spanPicks] = await Promise.all([
    askMany(decide, calendarEventDay, days.map((d) => ({ ...base, ...d })), userId),
    decide.one(calendarEventStartHour, base, userId),
    decide.one(calendarEventEndHour, base, userId),
    decide.one(calendarEventRepeat, base, userId),
    decide.one(calendarEventVisibility, base, userId),
    decide.one(calendarEventCall, base, userId),
    askMany(decide, calendarEventGuest, people.map((p): EventGuestInput => ({ ...base, person: { key: p.key, label: p.label } })), userId),
    askMany(decide, calendarEventSpan, spans.map((s): EventSpanInput => ({ ...base, ...s })), userId),
  ])

  const day = best(days, dayPicks, 'meant')?.day ?? null
  const allDay = startPick.choice === 'all_day'
  const startHour = hourOf(startPick.choice)
  const endHour = allDay ? null : hourOf(endPick.choice)

  const quarter = (which: 'start' | 'end', hour: number): EventQuarterInput => ({ ...base, which, hour })
  const [startQuarter, endQuarter] = await Promise.all([
    startHour === null ? null : decide.one(calendarEventQuarter, quarter('start', startHour), userId),
    endHour === null ? null : decide.one(calendarEventQuarter, quarter('end', endHour), userId),
  ])

  const first = day ?? today
  let startTime: string | null = null
  let endTime: string | null = null
  let endDay: string | null = allDay ? first : null
  if (startHour !== null) {
    const startMin = startHour * 60 + MINUTES[startQuarter!.choice as QuarterChoice]
    // No end said: an hour, as a new event in the dialog.
    let endMin = endHour === null ? startMin + 60 : endHour * 60 + MINUTES[endQuarter!.choice as QuarterChoice]
    if (endMin <= startMin) endMin += 24 * 60
    startTime = `${pad(startHour)}:${pad(startMin % 60)}`
    endTime = `${pad(Math.floor(endMin / 60) % 24)}:${pad(endMin % 60)}`
    endDay = addDays(first, Math.floor(endMin / (24 * 60)))
  }

  const guests = people.filter((_p, i) => guestPicks[i]!.choice === 'invited')
  const visibility = visibilityPick.choice === 'unsaid' ? null : (visibilityPick.choice as Visibility)

  return {
    title: best(spans, spanPicks, 'title')?.span ?? null,
    location: best(spans, spanPicks, 'place')?.span ?? null,
    day,
    allDay,
    startTime,
    endDay,
    endTime,
    repeat: repeatOf(repeatPick.choice as RepeatChoice, first),
    visibility,
    withCall: callPick.choice === 'with_call',
    guests: guests.filter((g) => g.member !== null && memberIds.has(g.member)).map((g) => g.member!),
    externalGuests: guests.filter((g) => g.email !== null).map((g) => ({ email: g.email!, name: g.name })),
  }
}

/** Live: Jev through the SDK's decisions (pick / pickMany: enforced, no current judge); an unanswered question fails loud. */
export const liveEventDecide: EventDecide = {
  async one(kind, input, requestedBy) {
    return picked(kind.id, await decisionsOf(calendarContext()).pick(kind, input, { requestedBy, subjectUserId: requestedBy }))
  },
  async many(kind, inputs, requestedBy) {
    const results = await decisionsOf(calendarContext()).pickMany(kind, inputs, { requestedBy, subjectUserId: requestedBy })
    return results.map((r) => picked(kind.id, r))
  },
}

function picked(kind: string, r: { outcome: string; choice?: string; distribution?: Record<string, number> | null }): EventPick {
  if (r.outcome !== 'decided' || typeof r.choice !== 'string') throw new CalendarError('upstream', `${kind}: Jev gave no answer (${r.outcome}).`)
  return { choice: r.choice, distribution: r.distribution ?? { [r.choice]: 1 } }
}
