import { describe, expect, it } from 'vitest'
import { invitationIcs } from './ics'
import { IcsError, readInvitation } from './ics-read'

const TZ = 'Europe/Berlin'
const ics = (event: string[], opts: { method?: string | null; zone?: string[] } = {}) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    ...(opts.method === null ? [] : [`METHOD:${opts.method ?? 'REQUEST'}`]),
    ...(opts.zone ?? []),
    'BEGIN:VEVENT',
    'UID:u-1@sender.example',
    'ORGANIZER;CN="Voss, Mara":mailto:Mara@Sender.example',
    ...event,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n')
const OUTLOOK = [
  'BEGIN:VTIMEZONE', 'TZID:W. Europe Standard Time',
  'BEGIN:STANDARD', 'DTSTART:16010101T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10', 'END:STANDARD',
  'BEGIN:DAYLIGHT', 'DTSTART:16010101T020000', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3', 'END:DAYLIGHT',
  'END:VTIMEZONE',
]

describe('reading an invitation (text/calendar)', () => {
  it('who, what and when; folded and escaped text', () => {
    const got = readInvitation(ics(['SEQUENCE:2', 'DTSTART:20261119T140000Z', 'DTEND:20261119T143000Z', 'SUMMARY:Planning\\, Q1 and a', '  longer name', 'LOCATION:Room 1']), TZ)
    expect(got).toEqual({
      kind: 'request',
      uid: 'u-1@sender.example',
      recurrenceId: '',
      sequence: 2,
      title: 'Planning, Q1 and a longer name',
      organizer: { email: 'mara@sender.example', name: 'Voss, Mara' },
      location: 'Room 1',
      startsAt: new Date('2026-11-19T14:00:00Z'),
      endsAt: new Date('2026-11-19T14:30:00Z'),
      allDay: false,
      timeZone: TZ,
      rrule: null,
      holdable: true,
    })
  })

  it('keeps an escaped backslash, and reads past a byte order mark', () => {
    const B = String.fromCharCode(92)
    const got = readInvitation(String.fromCharCode(0xfeff) + ics(['DTSTART:20261119T140000Z', `SUMMARY:a${B}${B}n b${B};c`]), TZ)
    expect(got?.title).toBe(`a${B}n b;c`)
  })

  it('reads what Calendar itself sends', () => {
    const own = invitationIcs({
      uid: 'x@example.com', stamp: new Date('2026-11-12T09:00:00Z'), start: new Date('2026-11-19T14:00:00Z'), end: new Date('2026-11-19T15:00:00Z'),
      summary: 'Grüße; alle, zusammen', description: null, location: null, organizer: { name: 'Ana', address: 'ana@example.com' }, attendees: [{ name: null, address: 'x@y.example' }],
    })
    expect(readInvitation(own, TZ)).toMatchObject({ title: 'Grüße; alle, zusammen', sequence: 0 })
  })

  it('zones: IANA, Outlook’s own (summer and winter), zone-less = the reader’s', () => {
    const start = (line: string, zone?: string[]) => readInvitation(ics([line, 'DURATION:PT1H'], { zone }), TZ)!.startsAt.toISOString()
    expect(start('DTSTART;TZID=America/New_York:20261119T090000')).toBe('2026-11-19T14:00:00.000Z')
    expect(start('DTSTART;TZID=W. Europe Standard Time:20261119T150000', OUTLOOK)).toBe('2026-11-19T14:00:00.000Z')
    expect(start('DTSTART;TZID=W. Europe Standard Time:20270701T150000', OUTLOOK)).toBe('2027-07-01T13:00:00.000Z')
    expect(start('DTSTART;TZID=W. Europe Standard Time:20270115T150000', OUTLOOK)).toBe('2027-01-15T14:00:00.000Z')
    expect(start('DTSTART:20261119T150000')).toBe('2026-11-19T14:00:00.000Z')
    expect(() => start('DTSTART;TZID=Nowhere:20261119T150000')).toThrow(IcsError)
  })

  it('all-day: days in the reader’s zone', () => {
    expect(readInvitation(ics(['DTSTART;VALUE=DATE:20261119', 'DTEND;VALUE=DATE:20261121']), TZ)).toMatchObject({
      allDay: true, startsAt: new Date('2026-11-18T23:00:00Z'), endsAt: new Date('2026-11-20T23:00:00Z'), title: '',
    })
    expect(readInvitation(ics(['DTSTART;VALUE=DATE:20261119']), TZ)).toMatchObject({ endsAt: new Date('2026-11-19T23:00:00Z') })
  })

  it('a series Calendar expands is holdable; one it can’t, or with exceptions, is not', () => {
    const series = (...more: string[]) => readInvitation(ics(['DTSTART;TZID=Europe/Paris:20261119T150000', 'DURATION:PT1H', ...more]), TZ)!
    expect(series('RRULE:FREQ=WEEKLY;WKST=SU;BYDAY=TH')).toMatchObject({ holdable: true, timeZone: 'Europe/Paris', rrule: expect.stringContaining('FREQ=WEEKLY') })
    expect(series('RRULE:FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=1').holdable).toBe(false)
    // Wish 0dcca583: a monthly series on a weekday keeps its BYDAY.
    expect(series('RRULE:FREQ=MONTHLY;INTERVAL=3;BYDAY=3TH')).toMatchObject({ holdable: true, rrule: 'FREQ=MONTHLY;INTERVAL=3;BYDAY=3TH' })
    expect(series('RRULE:FREQ=WEEKLY', 'EXDATE:20261126T140000Z').holdable).toBe(false)
  })

  it('cancellations and one changed date of a series', () => {
    expect(readInvitation(ics(['DTSTART:20261119T140000Z'], { method: 'CANCEL' }), TZ)?.kind).toBe('cancel')
    expect(readInvitation(ics(['RECURRENCE-ID:20261119T140000Z', 'DTSTART:20261119T160000Z']), TZ)?.recurrenceId).toBe('2026-11-19T14:00:00.000Z')
  })

  it('not an invitation: an answer, a published calendar, no method; malformed is refused', () => {
    for (const method of ['REPLY', 'PUBLISH', null]) expect(readInvitation(ics(['DTSTART:20261119T140000Z'], { method }), TZ)).toBeNull()
    expect(() => readInvitation('hello', TZ)).toThrow(IcsError)
    expect(() => readInvitation(ics([]), TZ)).toThrow(/DTSTART/)
    expect(() => readInvitation(ics(['DTSTART:20261341T140000Z']), TZ)).toThrow(IcsError)
  })
})
