import { describe, expect, it } from 'vitest'
import type { AnyDecisionKind } from '$lib/server/decisions/kind'
import { DECISION_KINDS } from '../decision-kinds'
import { CALENDAR_DECISION_KINDS } from './decision-kinds'
import { dayLabel, EVENT_PARSE_LIMITS, parseEventText, textSpans, type EventDecide, type EventParseDeps, type EventPick } from './event-parse'

/** Friday 4 December 2026, 15:20 in Berlin. */
const NOW = new Date('2026-12-04T14:20:00Z')
const ZONE = 'Europe/Berlin'

type Answer = (kind: string, input: Record<string, unknown>) => string
const pick = (choice: string): EventPick => ({ choice, distribution: { [choice]: 0.9 } })

/** A fake Jev: answers each question by kind and input, records every call. */
function fakeJev(answer: Answer) {
  const calls: Array<{ kind: string; size: number; who: string }> = []
  const decide: EventDecide = {
    async one(kind: AnyDecisionKind, input, who) {
      calls.push({ kind: kind.id, size: 1, who })
      return pick(answer(kind.id, input as Record<string, unknown>))
    },
    async many(kind: AnyDecisionKind, inputs, who) {
      calls.push({ kind: kind.id, size: inputs.length, who })
      return inputs.map((i) => pick(answer(kind.id, i as Record<string, unknown>)))
    },
  }
  return { decide, calls }
}

const defaults: Record<string, string> = {
  'calendar.event_day': 'not_meant',
  'calendar.event_start_hour': 'unsaid',
  'calendar.event_end_hour': 'unsaid',
  'calendar.event_quarter': 'm00',
  'calendar.event_repeat': 'none',
  'calendar.event_visibility': 'unsaid',
  'calendar.event_call': 'without_call',
  'calendar.event_guest': 'not_invited',
  'calendar.event_span': 'neither',
}

function deps(answer: Answer, extra: Partial<EventParseDeps> = {}) {
  const jev = fakeJev((kind, input) => answer(kind, input) ?? defaults[kind]!)
  const d: EventParseDeps = {
    decide: jev.decide,
    members: async () => [
      { id: 'u-ana', name: 'Ana Adler' },
      { id: 'u-bo', name: 'Bo Berg' },
    ],
    contacts: async () => [{ name: 'Carla Client', email: 'carla@acme.test' }],
    now: () => NOW,
    ...extra,
  }
  return { d, calls: jev.calls }
}

describe('parseEventText', () => {
  it('fills day, times, title and guest from Jev’s answers ("next Tuesday from 2 to 3 lunch with Ana")', async () => {
    const { d, calls } = deps((kind, i) => {
      if (kind === 'calendar.event_day') return i.day === '2026-12-08' ? 'meant' : 'not_meant'
      if (kind === 'calendar.event_start_hour') return 'h14'
      if (kind === 'calendar.event_end_hour') return 'h15'
      if (kind === 'calendar.event_guest') return (i.person as { key: string }).key === 'member:u-ana' ? 'invited' : 'not_invited'
      if (kind === 'calendar.event_span') return i.span === 'lunch with Ana' ? 'title' : 'neither'
      return undefined as unknown as string
    })
    const out = await parseEventText(d, 'u-me', { text: 'next Tuesday from 2 to 3 lunch with Ana', timeZone: ZONE })
    expect(out).toEqual({
      title: 'lunch with Ana',
      location: null,
      day: '2026-12-08',
      allDay: false,
      startTime: '14:00',
      endDay: '2026-12-08',
      endTime: '15:00',
      repeat: { freq: 'none', interval: 1, days: [] },
      visibility: null,
      withCall: false,
      guests: ['u-ana'],
      externalGuests: [],
    })
    // Every call is billed to the person; the day is one batch over the next days.
    expect(calls.every((c) => c.who === 'u-me')).toBe(true)
    expect(calls.filter((c) => c.kind === 'calendar.event_day')).toEqual([{ kind: 'calendar.event_day', size: EVENT_PARSE_LIMITS.days, who: 'u-me' }])
    expect(calls.filter((c) => c.kind === 'calendar.event_quarter')).toHaveLength(2)
  })

  it('takes the most confident day and title among several yeses', async () => {
    const jev: EventDecide = {
      one: async (kind) => pick(defaults[kind.id]!),
      many: async (kind, inputs) =>
        inputs.map((raw) => {
          const i = raw as unknown as Record<string, string>
          if (kind.id === 'calendar.event_day') return i.day === '2026-12-05' ? { choice: 'meant', distribution: { meant: 0.6 } } : i.day === '2026-12-12' ? { choice: 'meant', distribution: { meant: 0.8 } } : pick('not_meant')
          if (kind.id === 'calendar.event_span') return i.span === 'dentist' ? { choice: 'title', distribution: { title: 0.95 } } : i.span === 'the dentist' ? { choice: 'title', distribution: { title: 0.7 } } : pick('neither')
          return pick(defaults[kind.id]!)
        }),
    }
    const out = await parseEventText({ ...deps(() => undefined as unknown as string).d, decide: jev }, 'u-me', { text: 'the dentist on Saturday', timeZone: ZONE })
    expect(out.day).toBe('2026-12-12')
    expect(out.title).toBe('dentist')
  })

  it('an all-day yearly event, private, at a place, with a contact and a call', async () => {
    const { d, calls } = deps((kind, i) => {
      if (kind === 'calendar.event_day') return i.day === '2026-12-24' ? 'meant' : 'not_meant'
      if (kind === 'calendar.event_start_hour') return 'all_day'
      if (kind === 'calendar.event_end_hour') return 'h10'
      if (kind === 'calendar.event_repeat') return 'yearly'
      if (kind === 'calendar.event_visibility') return 'private'
      if (kind === 'calendar.event_call') return 'with_call'
      if (kind === 'calendar.event_guest') return (i.person as { key: string }).key === 'contact:carla@acme.test' ? 'invited' : 'not_invited'
      if (kind === 'calendar.event_span') return i.span === 'Christmas' ? 'title' : i.span === 'Hamburg' ? 'place' : 'neither'
      return undefined as unknown as string
    })
    const out = await parseEventText(d, 'u-me', { text: 'Christmas in Hamburg with Carla every year, private, video call', timeZone: ZONE })
    expect(out).toMatchObject({
      title: 'Christmas',
      location: 'Hamburg',
      day: '2026-12-24',
      allDay: true,
      startTime: null,
      endTime: null,
      endDay: '2026-12-24',
      repeat: { freq: 'YEARLY', interval: 1, days: [] },
      visibility: 'private',
      withCall: true,
      guests: [],
      externalGuests: [{ email: 'carla@acme.test', name: 'Carla Client' }],
    })
    // All day: no quarter is asked.
    expect(calls.some((c) => c.kind === 'calendar.event_quarter')).toBe(false)
  })

  it('weekly repeats on the day’s weekday; every two weeks is interval 2; weekdays is Mon–Fri', async () => {
    const run = async (repeat: string) =>
      (
        await parseEventText(
          deps((kind, i) => (kind === 'calendar.event_day' ? (i.day === '2026-12-08' ? 'meant' : 'not_meant') : kind === 'calendar.event_repeat' ? repeat : (undefined as unknown as string))).d,
          'u-me',
          { text: 'standup on Tuesdays', timeZone: ZONE },
        )
      ).repeat
    expect(await run('weekly')).toEqual({ freq: 'WEEKLY', interval: 1, days: ['TU'] })
    expect(await run('every_two_weeks')).toEqual({ freq: 'WEEKLY', interval: 2, days: ['TU'] })
    expect(await run('weekdays')).toEqual({ freq: 'WEEKLY', interval: 1, days: ['MO', 'TU', 'WE', 'TH', 'FR'] })
  })

  it('a start without an end lasts an hour; quarters set the minutes; an end past midnight is the next day', async () => {
    const one = await parseEventText(
      deps((kind, i) => (kind === 'calendar.event_start_hour' ? 'h09' : kind === 'calendar.event_quarter' ? (i.which === 'start' ? 'm30' : 'm00') : (undefined as unknown as string))).d,
      'u-me',
      { text: 'call at half past nine', timeZone: ZONE },
    )
    expect(one).toMatchObject({ day: null, startTime: '09:30', endTime: '10:30', endDay: '2026-12-04' })

    const late = await parseEventText(
      deps((kind, i) =>
        kind === 'calendar.event_day' ? (i.day === '2026-12-05' ? 'meant' : 'not_meant') : kind === 'calendar.event_start_hour' ? 'h22' : kind === 'calendar.event_end_hour' ? 'h01' : kind === 'calendar.event_quarter' ? (i.which === 'end' ? 'm15' : 'm00') : (undefined as unknown as string),
      ).d,
      'u-me',
      { text: 'party tomorrow 10pm to 1:15', timeZone: ZONE },
    )
    expect(late).toMatchObject({ day: '2026-12-05', startTime: '22:00', endDay: '2026-12-06', endTime: '01:15' })
  })

  it('nothing said about time keeps the dialog’s own (all nulls)', async () => {
    const out = await parseEventText(deps(() => undefined as unknown as string).d, 'u-me', { text: 'something', timeZone: ZONE })
    expect(out).toMatchObject({ title: null, day: null, allDay: false, startTime: null, endDay: null, endTime: null, visibility: null })
  })

  it('fails loud on an empty or too long text and an unknown zone', async () => {
    const { d } = deps(() => undefined as unknown as string)
    await expect(parseEventText(d, 'u-me', { text: '  ', timeZone: ZONE })).rejects.toThrow(/Describe the event/)
    await expect(parseEventText(d, 'u-me', { text: 'x'.repeat(301), timeZone: ZONE })).rejects.toThrow(/under 300/)
    await expect(parseEventText(d, 'u-me', { text: 'lunch', timeZone: 'Mars/Base' })).rejects.toThrow(/time zone/)
  })

  it('splits many people into several batch calls of at most perCall questions', async () => {
    const members = Array.from({ length: 130 }, (_, n) => ({ id: `u-${n}`, name: `Person ${n}` }))
    const { d, calls } = deps(() => undefined as unknown as string, { members: async () => members, contacts: async () => [] })
    await parseEventText(d, 'u-me', { text: 'lunch', timeZone: ZONE })
    expect(calls.filter((c) => c.kind === 'calendar.event_guest').map((c) => c.size)).toEqual([60, 60, 10])
  })
})

describe('textSpans', () => {
  it('all contiguous word spans up to the limit, edge punctuation trimmed', () => {
    expect(textSpans('Lunch, with Ana!').map((s) => s.span)).toEqual(['Lunch', 'Lunch with', 'Lunch with Ana', 'with', 'with Ana', 'Ana'])
    const long = textSpans(Array.from({ length: 40 }, (_, n) => `w${n}`).join(' '))
    expect(Math.max(...long.map((s) => s.words))).toBe(EVENT_PARSE_LIMITS.spanWords)
    expect(Math.max(...long.map((s) => s.at))).toBe(EVENT_PARSE_LIMITS.words - 1)
  })
})

describe('dayLabel', () => {
  it('names the day with its weekday, date and place relative to today', () => {
    expect(dayLabel('2026-12-04', '2026-12-04', 0)).toBe('Friday, 4 December 2026 — today, this week')
    expect(dayLabel('2026-12-05', '2026-12-04', 1)).toBe('Saturday, 5 December 2026 — tomorrow, this week')
    expect(dayLabel('2026-12-08', '2026-12-04', 4)).toBe('Tuesday, 8 December 2026 — in 4 days, next week')
    expect(dayLabel('2026-12-15', '2026-12-04', 11)).toBe('Tuesday, 15 December 2026 — in 11 days, in 2 weeks')
  })
})

describe('calendar decision kinds', () => {
  it('are in the catalog, enforced, and never log what was said', () => {
    for (const kind of CALENDAR_DECISION_KINDS) {
      expect(DECISION_KINDS.get(kind.id)).toBe(kind)
      expect(kind.status).toBe('enforced')
    }
    const base = { userId: 'u-me', text: 'secret dentist appointment', now: 'now' }
    const inputs: Record<string, object> = {
      'calendar.event_day': { ...base, day: '2026-12-08', label: 'x' },
      'calendar.event_quarter': { ...base, which: 'start', hour: 9 },
      'calendar.event_guest': { ...base, person: { key: 'member:u-ana', label: 'Ana' } },
      'calendar.event_span': { ...base, span: 'secret dentist', at: 0, words: 2 },
    }
    for (const kind of CALENDAR_DECISION_KINDS) {
      const logged = JSON.stringify(kind.logInput(inputs[kind.id] ?? base))
      expect(logged).not.toContain('secret')
      expect(logged).not.toContain('dentist')
    }
  })
})
