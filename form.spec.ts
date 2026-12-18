import type { OccurrenceDto, ProposalDto } from './types'
import { describe, expect, it } from 'vitest'
import type { ParsedEvent } from './event-parse'
import { applyParsed, editDraft, eventFormInput, newDraft, NO_REPEAT, proposalDraft, repeatFromRrule, repeatToRrule, type DialogFields, type RepeatForm } from './form'

const fd = (entries: Array<[string, string]>) => {
  const f = new FormData()
  for (const [k, v] of entries) f.append(k, v)
  return f
}

const none: RepeatForm = { freq: 'none', interval: 1, days: [], end: 'never', until: '', count: 10, custom: null, monthlyBy: 'weekday' }
/** A Tuesday, the 2nd of its month. */
const day = '2026-12-08'

describe('repeat ↔ RRULE', () => {
  it.each([
    [{ ...none }, null],
    [{ ...none, freq: 'DAILY' }, 'FREQ=DAILY'],
    [{ ...none, freq: 'WEEKLY', days: ['MO', 'TH'], interval: 2 }, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH'],
    [{ ...none, freq: 'MONTHLY', monthlyBy: 'day', end: 'after', count: 6 }, 'FREQ=MONTHLY;BYMONTHDAY=8;COUNT=6'],
    [{ ...none, freq: 'MONTHLY', interval: 3 }, 'FREQ=MONTHLY;INTERVAL=3;BYDAY=2TU'],
    [{ ...none, freq: 'YEARLY', end: 'on', until: '2030-12-31' }, 'FREQ=YEARLY;UNTIL=20301231'],
  ] as const)('%j → %s', (form, rrule) => {
    expect(repeatToRrule(form as RepeatForm, day)).toBe(rrule)
    if (rrule) expect(repeatFromRrule(rrule)).toEqual({ ...none, ...form, days: [...form.days] })
  })

  it('a new monthly repeat keeps the weekday (wish 0dcca583): every 3 months on the 2nd Tuesday, never a weekend', () => {
    expect(NO_REPEAT.monthlyBy).toBe('weekday')
    expect(repeatToRrule({ ...none, freq: 'MONTHLY', interval: 3 }, '2026-12-29')).toBe('FREQ=MONTHLY;INTERVAL=3;BYDAY=-1TU')
  })

  it('a monthly rule on a weekday or a day of the month is the dialog’s own; others are kept as they are', () => {
    expect(repeatFromRrule('FREQ=MONTHLY;BYDAY=-1FR')).toMatchObject({ freq: 'MONTHLY', monthlyBy: 'weekday', custom: null })
    expect(repeatFromRrule('FREQ=MONTHLY')).toMatchObject({ monthlyBy: 'day', custom: null })
    const last = repeatFromRrule('FREQ=MONTHLY;BYMONTHDAY=-1')
    expect(last.custom).toBe('FREQ=MONTHLY;BYMONTHDAY=-1')
    expect(repeatToRrule(last, day)).toBe('FREQ=MONTHLY;BYMONTHDAY=-1')
  })

  it('“after 0 times” or “until” without a day is refused, not guessed', () => {
    expect(() => repeatToRrule({ ...none, freq: 'DAILY', end: 'on', until: '' }, day)).toThrow('day')
    expect(() => repeatToRrule({ ...none, freq: 'DAILY', end: 'after', count: 0 }, day)).toThrow('times')
  })
})

describe('eventFormInput', () => {
  const base: Array<[string, string]> = [
    ['title', ' Planning '],
    ['startDay', '2026-11-16'],
    ['startTime', '10:00'],
    ['endDay', '2026-11-16'],
    ['endTime', '11:00'],
    ['timeZone', 'Europe/Berlin'],
    ['location', 'Room 2'],
    ['notes', ''],
    ['visibility', 'private'],
    ['repeat', 'WEEKLY'],
    ['repeatInterval', '1'],
    ['repeatDay', 'MO'],
    ['repeatEnd', 'never'],
    ['guest', 'ben'],
    ['guestEmail', 'mara@northwind.example'],
    ['guestEmailName', 'Mara Voss'],
  ]

  it('a new timed event: wall times, its zone, the rule and the guests', () => {
    expect(eventFormInput(fd(base))).toEqual({
      id: null,
      occurrenceStart: null,
      proposalId: null,
      withCall: false,
      hadCall: false,
      agenda: [],
      input: {
        title: ' Planning ',
        allDay: false,
        start: '2026-11-16T10:00',
        end: '2026-11-16T11:00',
        timeZone: 'Europe/Berlin',
        location: 'Room 2',
        notes: '',
        visibility: 'private',
        rrule: 'FREQ=WEEKLY;BYDAY=MO',
        attendees: [{ memberId: 'ben' }, { email: 'mara@northwind.example', name: 'Mara Voss' }],
      },
    })
  })

  it('an all-day event sends days', () => {
    const out = eventFormInput(fd([...base, ['allDay', 'on'], ['id', 'e1']]))
    expect(out.id).toBe('e1')
    expect(out.input).toMatchObject({ allDay: true, start: '2026-11-16', end: '2026-11-16' })
  })

  it('“this event” of a series sends neither the rule nor the guests', () => {
    const out = eventFormInput(fd([...base, ['id', 's1'], ['scope', 'one'], ['occurrenceStart', '2026-11-16T09:00:00.000Z']]))
    expect(out.occurrenceStart).toBe('2026-11-16T09:00:00.000Z')
    expect(out.input).not.toHaveProperty('rrule')
    expect(out.input).not.toHaveProperty('attendees')
  })
})

describe('drafts for the dialog', () => {
  it('a new event starts at the slot (or 09:00) for an hour, in the viewer’s zone, with their default visibility', () => {
    expect(newDraft({ day: '2026-11-16', time: '14:00', timeZone: 'Europe/Berlin', visibility: 'busy' })).toMatchObject({
      id: null,
      title: '',
      allDay: false,
      startDay: '2026-11-16',
      startTime: '14:00',
      endDay: '2026-11-16',
      endTime: '15:00',
      timeZone: 'Europe/Berlin',
      visibility: 'busy',
      repeat: { freq: 'none' },
    })
    expect(newDraft({ day: '2026-11-16', time: null, timeZone: 'UTC', visibility: 'private' })).toMatchObject({ startTime: '09:00', endTime: '10:00' })
    expect(newDraft({ day: '2026-11-16', time: '23:30', timeZone: 'UTC', visibility: 'busy' })).toMatchObject({ endDay: '2026-11-17', endTime: '00:30' })
  })

  it('an instance of a series offers this one (its own time) or all of them (the series’ time)', () => {
    const occ = {
      key: 'k',
      start: '2026-11-16T09:00:00.000Z',
      end: '2026-11-16T09:30:00.000Z',
      allDay: false,
      ownerId: 'ana',
      ownerName: 'Ana Lind',
      view: 'full',
      title: 'Standup',
      status: 'confirmed',
      occurrenceStart: '2026-11-16T09:00:00.000Z',
      event: {
        id: 's1',
        ownerId: 'ana',
        ownerName: 'Ana Lind',
        title: 'Standup',
        notes: null,
        location: null,
        start: '2026-11-02T09:00:00.000Z',
        end: '2026-11-02T09:30:00.000Z',
        allDay: false,
        timeZone: 'Europe/Berlin',
        localStart: '2026-11-02T10:00',
        localEnd: '2026-11-02T10:30',
        visibility: 'company',
        status: 'confirmed',
        rrule: 'FREQ=WEEKLY;BYDAY=MO',
        seriesId: null,
        originalStart: null,
        attendees: [
          { memberId: 'ben', email: null, name: 'Ben Ode', role: 'required', rsvp: 'needs_action' },
          { memberId: null, email: 'mara@northwind.example', name: 'Mara Voss', role: 'required', rsvp: 'needs_action' },
        ],
        callId: null,
        joinUrl: null,
        source: 'local',
        canEdit: true,
        myResponse: null,
      },
    } satisfies OccurrenceDto
    const d = editDraft(occ)
    // The occurrence's own end, so the dialog knows when its call is over.
    expect(d.ends).toBe('2026-11-16T09:30:00.000Z')
    expect(newDraft({ day: '2026-11-16', time: null, timeZone: 'UTC', visibility: 'busy' }).ends).toBeNull()
    const withCall = editDraft({ ...occ, event: { ...occ.event, callId: 'c1', joinUrl: '/calls/c1' } })
    expect(withCall).toMatchObject({ callId: 'c1', joinUrl: '/calls/c1' })
    expect(d).toMatchObject({
      id: 's1',
      occurrenceStart: '2026-11-16T09:00:00.000Z',
      inSeries: true,
      startDay: '2026-11-16',
      startTime: '10:00',
      series: { startDay: '2026-11-02', startTime: '10:00', endDay: '2026-11-02', endTime: '10:30' },
      visibility: 'company',
      repeat: { freq: 'WEEKLY', days: ['MO'] },
      guests: ['ben'],
      guestLabels: ['Ben Ode', 'Mara Voss'],
      guestRsvps: ['needs_action', 'needs_action'],
      myResponse: null,
      externalGuests: [{ email: 'mara@northwind.example', name: 'Mara Voss' }],
    })
  })
})

describe('the dialog for an appointment found in mail (K7 Edit)', () => {
  const proposal: ProposalDto = {
    id: 'p-1',
    state: 'open',
    title: 'Call with Mara Voss',
    start: '2026-11-19T14:00:00.000Z',
    end: '2026-11-19T14:30:00.000Z',
    timeZone: 'Europe/Berlin',
    localStart: '2026-11-19T15:00',
    localEnd: '2026-11-19T15:30',
    location: null,
    call: 'https://meet.example/abc',
    attendees: [{ email: 'mara@sender.example', name: 'Mara Voss' }],
    eventId: null,
    organizer: null,
    allDay: false,
    rrule: null,
    replacesEventId: null,
    mail: { messageId: 'm-1', mailboxId: 'b-1', subject: 'Re: Call?', from: { name: 'Mara Voss', address: 'mara@sender.example' } },
  }

  it('starts as Accept would create it: the time in its zone, the link as the place, the people from the mail as guests', () => {
    expect(proposalDraft(proposal, 'busy')).toMatchObject({
      id: null,
      proposalId: 'p-1',
      title: 'Call with Mara Voss',
      startDay: '2026-11-19',
      startTime: '15:00',
      endDay: '2026-11-19',
      endTime: '15:30',
      timeZone: 'Europe/Berlin',
      location: 'https://meet.example/abc',
      notes: '',
      visibility: 'busy',
      externalGuests: [{ email: 'mara@sender.example', name: 'Mara Voss' }],
    })
  })

  it('with a place too, the link goes in the notes', () => {
    expect(proposalDraft({ ...proposal, location: 'Café Einstein' }, 'company')).toMatchObject({ location: 'Café Einstein', notes: 'https://meet.example/abc' })
  })

  it('the posted form carries the proposal it accepts', () => {
    const form = new FormData()
    form.set('proposalId', 'p-1')
    form.set('title', 'x')
    expect(eventFormInput(form).proposalId).toBe('p-1')
    expect(eventFormInput(new FormData()).proposalId).toBeNull()
  })
})

describe('a video call on the event (K3)', () => {
  it('a new call’s agenda (itinerary) comes as the agenda field’s JSON; anything else is refused, never guessed', () => {
    const form = new FormData()
    form.set('title', 'x')
    form.set('withCall', 'on')
    form.set('agenda', JSON.stringify([{ title: 'Intro', plannedMinutes: 5 }]))
    expect(eventFormInput(form).agenda).toEqual([{ title: 'Intro', plannedMinutes: 5 }])
    form.set('agenda', '{oops')
    expect(() => eventFormInput(form)).toThrow(/agenda could not be read/)
    form.set('agenda', '{"title":"Intro"}')
    expect(() => eventFormInput(form)).toThrow(/list of points/)
  })

  it('the posted form says whether the event should carry our call and whether it had one', () => {
    const form = new FormData()
    form.set('title', 'x')
    form.set('withCall', 'on')
    expect(eventFormInput(form)).toMatchObject({ withCall: true, hadCall: false })
    expect(eventFormInput(form)).not.toHaveProperty('callLink')
    form.set('hadCall', 'on')
    form.delete('withCall')
    expect(eventFormInput(form)).toMatchObject({ withCall: false, hadCall: true })
    expect(eventFormInput(new FormData()).withCall).toBe(false)
  })

  it('a draft carries the event’s call and where to join it; a new one has none', () => {
    expect(newDraft({ day: '2026-11-16', time: null, timeZone: 'Europe/Berlin', visibility: 'busy' })).toMatchObject({ callId: null, joinUrl: null })
  })
})

describe('applyParsed (describe the event, wish baf740d2)', () => {
  const cur: DialogFields = {
    title: '',
    allDay: false,
    startDay: '2026-12-04',
    startTime: '09:00',
    endDay: '2026-12-04',
    endTime: '10:00',
    location: '',
    visibility: 'busy',
    repeatChoice: 'none',
    repeat: { ...NO_REPEAT },
    guests: ['u-bo'],
    external: [],
    withCall: false,
  }
  const nothing: ParsedEvent = {
    title: null,
    location: null,
    day: null,
    allDay: false,
    startTime: null,
    endDay: null,
    endTime: null,
    repeat: { freq: 'none', interval: 1, days: [] },
    visibility: null,
    withCall: false,
    guests: [],
    externalGuests: [],
  }

  it('fills what was said and keeps the rest; guests are added', () => {
    expect(
      applyParsed(cur, {
        ...nothing,
        title: 'Lunch with Ana',
        day: '2026-12-08',
        startTime: '14:00',
        endDay: '2026-12-08',
        endTime: '15:00',
        repeat: { freq: 'WEEKLY', interval: 2, days: ['TU'] },
        guests: ['u-ana', 'u-bo'],
        externalGuests: [{ email: 'carla@acme.test', name: 'Carla' }],
        withCall: true,
      }),
    ).toEqual({
      ...cur,
      title: 'Lunch with Ana',
      startDay: '2026-12-08',
      startTime: '14:00',
      endDay: '2026-12-08',
      endTime: '15:00',
      repeatChoice: 'WEEKLY',
      repeat: { ...NO_REPEAT, freq: 'WEEKLY', interval: 2, days: ['TU'] },
      guests: ['u-bo', 'u-ana'],
      external: [{ email: 'carla@acme.test', name: 'Carla' }],
      withCall: true,
    })
  })

  it('nothing said changes nothing', () => {
    expect(applyParsed(cur, nothing)).toEqual(cur)
  })

  it('a day without a time moves the day and keeps the times; all day sets the span', () => {
    expect(applyParsed(cur, { ...nothing, day: '2026-12-10' })).toMatchObject({ startDay: '2026-12-10', endDay: '2026-12-10', startTime: '09:00', endTime: '10:00' })
    expect(applyParsed(cur, { ...nothing, day: '2026-12-24', allDay: true, endDay: '2026-12-24', visibility: 'private', location: 'Hamburg' })).toMatchObject({
      allDay: true,
      startDay: '2026-12-24',
      endDay: '2026-12-24',
      visibility: 'private',
      location: 'Hamburg',
    })
  })
})
