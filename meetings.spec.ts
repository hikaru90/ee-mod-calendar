import { describe, expect, it } from 'vitest'
import type { AttendeeRow, EventRow } from './store'
import { memoryInteractions } from 'eigen-sdk/official/test-kernel'
import {
  MEETING_HORIZON_PASS_EVERY_MS,
  MEETING_LEDGER_BATCH,
  meetingHorizonPass,
  meetingReporter,
  meetingReports,
  meetingSourceIds,
  reportingCalendarStore,
  reportingSyncStore,
  type MeetingLedger,
  type MeetingReporter,
} from './meetings'
import { createEvent, deleteEvent, updateEvent, type CalendarMember } from './service'
import { memorySyncStore, type PulledGuest } from './sync/store'
import { fixture, timed, user } from './test-fixtures'

/**
 * Calendar's reports to the core's interaction ledger: a meeting is who met whom and when (the
 * organiser, the guests, the start, the owner's calendar), never a title, notes or place; one per
 * occurrence of a repeating event; what is no longer a meeting is withdrawn; the backfill reports
 * every meeting once without waking anyone.
 */

const NOW = new Date('2026-11-12T09:00:00Z')
const at = new Date('2026-11-01T00:00:00Z')

const MEMBERS: CalendarMember[] = [
  { id: 'ana', name: 'Ana Lind', email: 'Ana@Example.com' },
  { id: 'ben', name: 'Ben Ode', email: 'ben@example.com' },
]
const members = new Map(MEMBERS.map((m) => [m.id, m]))

const event = (id: string, over: Partial<EventRow> = {}): EventRow => ({
  id,
  ownerId: 'ana',
  title: 'Pricing',
  notes: null,
  startsAt: new Date('2026-11-17T14:00:00Z'),
  endsAt: new Date('2026-11-17T15:00:00Z'),
  timeZone: 'UTC',
  allDay: false,
  location: null,
  callId: null,
  visibility: 'busy',
  status: 'confirmed',
  source: 'local',
  externalId: null,
  etag: null,
  rrule: null,
  exdates: [],
  recurrenceEndsAt: null,
  recurrenceId: null,
  originalStart: null,
  createdBy: 'ana',
  createdAt: at,
  updatedAt: at,
  ...over,
})

const guest = (eventId: string, over: Partial<AttendeeRow>): AttendeeRow => ({
  id: `${eventId}:${over.email ?? over.memberId}`,
  eventId,
  memberId: null,
  email: null,
  name: null,
  role: 'required',
  rsvp: 'needs_action',
  origin: 'local',
  createdAt: at,
  updatedAt: at,
  ...over,
})

function ledgerOver(host: ReturnType<typeof memoryInteractions>) {
  const calls = { report: 0, withdraw: 0 }
  const ledger: MeetingLedger = {
    report: (reports, options) => {
      calls.report++
      return host.report('calendar', reports, options)
    },
    withdraw: (ids) => {
      calls.withdraw++
      return host.withdraw('calendar', ids)
    },
    isOptedOut: (userId) => host.isOptedOut(userId),
  }
  return { ledger, calls }
}

/** The service over a reporting store (fixture members: olga, adam, ana, ben @example.com); the reporter's clock can move. */
function setup() {
  const f = fixture()
  const raw = f.store
  const host = memoryInteractions()
  const { ledger, calls } = ledgerOver(host)
  const clock = { now: NOW }
  const reporter = meetingReporter({ store: raw, members: f.deps.members, invitationOf: async () => null, ledger, now: () => clock.now })
  f.deps.store = reportingCalendarStore(raw, reporter)
  const held = () => [...host.rows.values()].sort((a, b) => a.sourceId.localeCompare(b.sourceId))
  return { deps: f.deps, raw, host, calls, reporter, held, clock }
}

/** An event read from Ana's connected Google calendar. */
const pulledEvent = (id: string, over: Partial<EventRow> = {}): EventRow =>
  event(id, { source: 'google', externalId: `g-${id}`, syncExternalId: `g-${id}`, syncIcalUid: `${id}@google.com`, ...over })

/** A guest read from the provider. */
const pulledGuest = (eventId: string, over: Partial<AttendeeRow>): AttendeeRow => guest(eventId, { origin: 'sync', rsvp: 'accepted', ...over })

describe('meetingReports', () => {
  it('a meeting with guests: the owner organises, every guest is a guest; its start, the owner and their address — no title, notes or place', async () => {
    const s = setup()
    const e = await createEvent(s.deps, user('ana'), {
      ...timed('2026-11-17', '15:00', '16:00', { title: 'Secret pricing', notes: 'confidential', location: 'Room 1' }),
      attendees: [{ memberId: 'ben' }, { email: 'Mara@Northwind.example', name: 'Mara Voss' }],
    })
    expect(s.held()).toEqual([
      {
        id: expect.any(String),
        sourceModule: 'calendar',
        sourceKind: 'meeting',
        sourceId: e.id,
        occurredAt: new Date('2026-11-17T14:00:00Z'),
        direction: 'meeting',
        memberUserId: 'ana',
        via: 'ana@example.com',
        exchangeId: e.id,
        participants: [
          { address: 'ana@example.com', role: 'from' },
          { address: 'ben@example.com', role: 'guest' },
          { address: 'mara@northwind.example', role: 'guest' },
        ],
      },
    ])
    expect(JSON.stringify(s.held())).not.toMatch(/Secret|confidential|Room 1|Mara Voss/)
    expect(s.host.recorded).toHaveLength(1)
  })

  it('nothing to report: only the owner, a guest who declined, a cancelled event, a former member, an address that is none', () => {
    const report = (root: EventRow, attendees: AttendeeRow[]) => meetingReports({ root, overrides: [], attendees, invitation: null }, members, NOW)
    const e = event('e-1')
    expect(report(e, [])).toEqual([])
    expect(report(e, [guest('e-1', { email: 'mara@northwind.example', rsvp: 'declined' })])).toEqual([])
    expect(report(event('e-1', { status: 'cancelled' }), [guest('e-1', { email: 'mara@northwind.example' })])).toEqual([])
    expect(report(e, [guest('e-1', { memberId: 'gone' })])).toEqual([])
    expect(report(e, [guest('e-1', { email: 'undisclosed-recipients:;' })])).toEqual([])
    expect(report(e, [guest('e-1', { email: 'mara@northwind.example', rsvp: 'tentative' })])).toHaveLength(1)
  })

  it('an accepted invitation: its organiser is `from` and the owner a guest, its UID the exchange; cancelled by its organiser, it is none', () => {
    const root = event('e-1', { source: 'email_proposal', externalId: 'mail-1' })
    const invitation = { uid: 'u-1', recurrenceId: '', organizer: 'Mara@Sender.example', cancelled: false }
    const [r] = meetingReports({ root, overrides: [], attendees: [], invitation }, members, NOW)
    expect(r).toMatchObject({
      sourceId: 'e-1',
      exchangeId: 'u-1',
      memberUserId: 'ana',
      via: 'ana@example.com',
      participants: [
        { address: 'mara@sender.example', role: 'from' },
        { address: 'ana@example.com', role: 'guest' },
      ],
    })
    const one = meetingReports({ root, overrides: [], attendees: [], invitation: { ...invitation, recurrenceId: '20261119T140000Z' } }, members, NOW)
    expect(one[0]!.exchangeId).toBe('u-1#20261119T140000Z')
    expect(meetingReports({ root, overrides: [], attendees: [], invitation: { ...invitation, cancelled: true } }, members, NOW)).toEqual([])
  })

  it('a repeating event: one meeting per occurrence, a changed instance under its occurrence’s id, removed and cancelled ones left out', () => {
    const root = event('s-1', {
      startsAt: new Date('2026-11-02T09:00:00Z'),
      endsAt: new Date('2026-11-02T09:30:00Z'),
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4',
      exdates: [new Date('2026-11-09T09:00:00Z')],
    })
    const moved = event('o-1', {
      recurrenceId: 's-1',
      originalStart: new Date('2026-11-16T09:00:00Z'),
      startsAt: new Date('2026-11-17T09:00:00Z'),
      endsAt: new Date('2026-11-17T09:30:00Z'),
    })
    const cancelled = event('o-2', {
      recurrenceId: 's-1',
      originalStart: new Date('2026-11-23T09:00:00Z'),
      startsAt: new Date('2026-11-23T09:00:00Z'),
      endsAt: new Date('2026-11-23T09:30:00Z'),
      status: 'cancelled',
    })
    const reports = meetingReports({ root, overrides: [moved, cancelled], attendees: [guest('s-1', { email: 'mara@northwind.example' })], invitation: null }, members, NOW)
    expect(reports.map((r) => [r.sourceId, r.occurredAt.toISOString(), r.exchangeId])).toEqual([
      ['s-1/2026-11-02T09:00:00.000Z', '2026-11-02T09:00:00.000Z', 's-1#2026-11-02T09:00:00.000Z'],
      ['s-1/2026-11-16T09:00:00.000Z', '2026-11-17T09:00:00.000Z', 's-1#2026-11-16T09:00:00.000Z'],
    ])
    // What a change or delete withdraws: every occurrence, the cancelled one too (not the removed one).
    expect(meetingSourceIds(root, [moved, cancelled], NOW)).toEqual([
      's-1/2026-11-02T09:00:00.000Z',
      's-1/2026-11-16T09:00:00.000Z',
      's-1/2026-11-23T09:00:00.000Z',
    ])
  })

  it('a series without an end is reported a year ahead', () => {
    const root = event('s-1', { startsAt: NOW, endsAt: new Date(NOW.getTime() + 1_800_000), rrule: 'FREQ=DAILY' })
    const reports = meetingReports({ root, overrides: [], attendees: [guest('s-1', { email: 'mara@northwind.example' })], invitation: null }, members, NOW)
    expect(reports).toHaveLength(365)
    expect(reports.at(-1)!.occurredAt.toISOString()).toBe('2027-11-11T09:00:00.000Z')
  })
})

describe('meetings from a connected Google / Microsoft calendar', () => {
  const report = (root: EventRow, attendees: AttendeeRow[]) => meetingReports({ root, overrides: [], attendees, invitation: null }, members, NOW)

  it('someone else organised it: they are `from`, the owner and the guests who did not decline are guests, the provider’s iCalUID the exchange', () => {
    const root = pulledEvent('e-1', { syncOrganizer: 'Mara@Northwind.example', syncIcalUid: '7kq2@google.com', syncOwnerRsvp: 'accepted' })
    const reports = report(root, [
      pulledGuest('e-1', { email: 'li@northwind.example' }),
      pulledGuest('e-1', { email: 'tom@northwind.example', rsvp: 'declined' }),
    ])
    expect(reports).toEqual([
      {
        sourceKind: 'meeting',
        sourceId: 'e-1',
        occurredAt: new Date('2026-11-17T14:00:00Z'),
        direction: 'meeting',
        memberUserId: 'ana',
        via: 'ana@example.com',
        exchangeId: '7kq2@google.com',
        participants: [
          { address: 'mara@northwind.example', role: 'from' },
          { address: 'ana@example.com', role: 'guest' },
          { address: 'li@northwind.example', role: 'guest' },
        ],
      },
    ])
  })

  it('the owner organised it: they are `from`; someone else organising with no other guest is still a meeting', () => {
    const own = report(pulledEvent('e-1'), [pulledGuest('e-1', { email: 'mara@northwind.example' })])
    expect(own[0]!.participants).toEqual([
      { address: 'ana@example.com', role: 'from' },
      { address: 'mara@northwind.example', role: 'guest' },
    ])
    const invitedOnly = report(pulledEvent('e-2', { syncOrganizer: 'mara@northwind.example', syncOwnerRsvp: 'tentative' }), [])
    expect(invitedOnly[0]!.participants).toEqual([
      { address: 'mara@northwind.example', role: 'from' },
      { address: 'ana@example.com', role: 'guest' },
    ])
  })

  it('nothing to report: the owner declined it, or no one but the owner is in it', () => {
    expect(report(pulledEvent('e-1', { syncOrganizer: 'mara@northwind.example', syncOwnerRsvp: 'declined' }), [pulledGuest('e-1', { email: 'li@northwind.example' })])).toEqual([])
    expect(report(pulledEvent('e-1'), [])).toEqual([])
  })

  it('both sides of one meeting count once: the organiser’s and a guest’s copy carry the same exchange', () => {
    // Ana organised it in her Google calendar; Ben's Google calendar holds his copy of the same meeting.
    const anas = report(pulledEvent('e-1', { syncIcalUid: 'shared-uid@google.com' }), [pulledGuest('e-1', { email: 'ben@example.com' })])
    const bens = report(
      pulledEvent('e-2', { ownerId: 'ben', syncOrganizer: 'ana@example.com', syncIcalUid: 'shared-uid@google.com', syncOwnerRsvp: 'accepted' }),
      [],
    )
    expect(anas[0]!.exchangeId).toBe('shared-uid@google.com')
    expect(bens[0]!.exchangeId).toBe('shared-uid@google.com')
    expect(bens[0]!.participants).toEqual([
      { address: 'ana@example.com', role: 'from' },
      { address: 'ben@example.com', role: 'guest' },
    ])
  })

  it('an event made here keeps its own id as the exchange, even once mirrored to Google', () => {
    const local = event('e-1', { syncConnectionId: 'c-1', syncExternalId: 'g-1', syncIcalUid: 'pushed@google.com' })
    expect(report(local, [guest('e-1', { email: 'mara@northwind.example' })])[0]!.exchangeId).toBe('e-1')
  })
})

describe('reportingCalendarStore', () => {
  it('moving an event reports it again under the same id (no second interactions.recorded); a title change reports nothing', async () => {
    const s = setup()
    const e = await createEvent(s.deps, user('ana'), { ...timed('2026-11-17', '15:00', '16:00'), attendees: [{ email: 'mara@northwind.example' }] })
    await updateEvent(s.deps, user('ana'), e.id, timed('2026-11-18', '10:00', '11:00'))
    expect(s.held().map((r) => [r.sourceId, r.occurredAt.toISOString()])).toEqual([[e.id, '2026-11-18T09:00:00.000Z']])
    expect(s.host.recorded).toHaveLength(1)
    const before = { ...s.calls }
    await updateEvent(s.deps, user('ana'), e.id, { title: 'Renamed', notes: 'x' })
    expect(s.calls).toEqual(before)
  })

  it('cancelling it, dropping its last guest or deleting it withdraws it; confirming it again reports it again', async () => {
    const s = setup()
    const e = await createEvent(s.deps, user('ana'), { ...timed('2026-11-17', '15:00', '16:00'), attendees: [{ memberId: 'ben' }] })
    expect(s.held()).toHaveLength(1)
    await updateEvent(s.deps, user('ana'), e.id, { status: 'cancelled' })
    expect(s.held()).toEqual([])
    await updateEvent(s.deps, user('ana'), e.id, { status: 'confirmed' })
    expect(s.held()).toHaveLength(1)
    await updateEvent(s.deps, user('ana'), e.id, { attendees: [] })
    expect(s.held()).toEqual([])

    const other = await createEvent(s.deps, user('ana'), { ...timed('2026-11-19', '15:00', '16:00'), attendees: [{ email: 'mara@northwind.example' }] })
    expect(s.held()).toHaveLength(1)
    await deleteEvent(s.deps, user('ana'), other.id)
    expect(s.held()).toEqual([])
  })

  it('a series: one instance changed or removed changes that one meeting; deleting the series withdraws every one', async () => {
    const s = setup()
    const series = await createEvent(s.deps, user('ana'), {
      ...timed('2026-11-02', '10:00', '10:30', { rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4' }),
      attendees: [{ email: 'mara@northwind.example' }],
    })
    const id = (iso: string) => `${series.id}/${iso}`
    expect(s.held().map((r) => r.sourceId)).toEqual([
      id('2026-11-02T09:00:00.000Z'),
      id('2026-11-09T09:00:00.000Z'),
      id('2026-11-16T09:00:00.000Z'),
      id('2026-11-23T09:00:00.000Z'),
    ])
    await updateEvent(s.deps, user('ana'), series.id, timed('2026-11-10', '10:00', '10:30'), { occurrenceStart: '2026-11-09T09:00:00.000Z' })
    expect(s.held().find((r) => r.sourceId === id('2026-11-09T09:00:00.000Z'))!.occurredAt.toISOString()).toBe('2026-11-10T09:00:00.000Z')
    expect(s.held()).toHaveLength(4)
    await deleteEvent(s.deps, user('ana'), series.id, { occurrenceStart: '2026-11-16T09:00:00.000Z' })
    await deleteEvent(s.deps, user('ana'), series.id, { occurrenceStart: '2026-11-09T09:00:00.000Z' })
    expect(s.held().map((r) => r.sourceId)).toEqual([id('2026-11-02T09:00:00.000Z'), id('2026-11-23T09:00:00.000Z')])
    await deleteEvent(s.deps, user('ana'), series.id)
    expect(s.held()).toEqual([])
  })

  it('never undoes the event when the ledger fails: it logs ids (no addresses, no title) and the backfill repairs it', async () => {
    const f = fixture()
    const logged: Array<{ message: string; fields: Record<string, unknown> }> = []
    const failing: Pick<MeetingReporter, 'sourceIds' | 'refresh' | 'withdraw'> = {
      sourceIds: async () => [],
      refresh: async () => {
        throw new Error('ledger down')
      },
      withdraw: async () => {},
    }
    f.deps.store = reportingCalendarStore(f.store, failing, (message, fields) => void logged.push({ message, fields }))
    const e = await createEvent(f.deps, user('ana'), { ...timed('2026-11-17', '15:00', '16:00', { title: 'Secret pricing' }), attendees: [{ email: 'mara@northwind.example' }] })
    expect(await f.store.getEvent(e.id)).not.toBeNull()
    expect(logged).toEqual([{ message: expect.stringContaining('interactions.backfill repairs it'), fields: { eventId: e.id, error: 'ledger down' } }])
    expect(JSON.stringify(logged)).not.toMatch(/northwind|example\.com|Secret/)
  })
})

describe('reportingSyncStore', () => {
  function syncSetup() {
    const sync = memorySyncStore()
    const host = memoryInteractions()
    const { ledger, calls } = ledgerOver(host)
    const reporter = meetingReporter({
      store: {
        getEvent: (id) => sync.getEvent(id),
        attendees: async (ids) => sync.guests.filter((g) => ids.includes(g.eventId)),
        overrides: async () => [],
        scanEvents: async () => [],
        scanSeries: async () => [],
      },
      members: async () => MEMBERS,
      invitationOf: async () => null,
      ledger,
      now: () => NOW,
    })
    return { sync, host, calls, store: reportingSyncStore(sync, reporter) }
  }
  const mara: PulledGuest = { email: 'mara@northwind.example', name: 'Mara Voss', role: 'required', rsvp: 'accepted' }

  it('a pulled event comes with its guests and is reported once; a pulled change moves it, a pulled delete withdraws it', async () => {
    const { sync, host, store } = syncSetup()
    await store.insertEvent(pulledEvent('e-1', { syncIcalUid: 'u-1@google.com' }), [mara])
    expect(sync.guests).toMatchObject([{ eventId: 'e-1', email: 'mara@northwind.example', origin: 'sync', rsvp: 'accepted' }])
    expect([...host.rows.values()].map((r) => [r.occurredAt.toISOString(), r.exchangeId])).toEqual([['2026-11-17T14:00:00.000Z', 'u-1@google.com']])
    expect(host.recorded).toHaveLength(1)
    await store.updateEvent('e-1', { startsAt: new Date('2026-11-18T14:00:00Z'), endsAt: new Date('2026-11-18T15:00:00Z'), syncEtag: 'e2' })
    expect([...host.rows.values()].map((r) => r.occurredAt.toISOString())).toEqual(['2026-11-18T14:00:00.000Z'])
    await store.deleteEvent('e-1')
    expect(host.rows.size).toBe(0)
  })

  it('the provider’s guest list changing reports again (the last guest declining withdraws it); the same list, a push’s stamps or a guestless event report nothing', async () => {
    const { host, calls, store } = syncSetup()
    await store.insertEvent(pulledEvent('e-1'), [mara])
    const before = { ...calls }
    expect(await store.replacePulledGuests('e-1', [mara])).toBe(false)
    await store.updateEvent('e-1', { syncConnectionId: 'c-1', syncExternalId: 'x-1', syncEtag: 'e3', syncRemoteUpdatedAt: NOW })
    await store.insertEvent(pulledEvent('e-2'), [])
    expect(calls).toEqual(before)
    expect(host.rows.size).toBe(1)

    expect(await store.replacePulledGuests('e-1', [mara, { email: 'li@northwind.example', name: null, role: 'optional', rsvp: 'needs_action' }])).toBe(true)
    expect([...host.rows.values()][0]).toMatchObject({
      participants: [
        { address: 'ana@example.com', role: 'from' },
        { address: 'mara@northwind.example', role: 'guest' },
        { address: 'li@northwind.example', role: 'guest' },
      ],
    })
    await store.replacePulledGuests('e-1', [{ ...mara, rsvp: 'declined' }])
    expect(host.rows.size).toBe(0)
  })

  it('a pulled meeting someone else organised is reported without other guests; the organiser, UID or the owner’s answer changing reports again', async () => {
    const { host, store } = syncSetup()
    await store.insertEvent(pulledEvent('e-1', { syncOrganizer: 'mara@northwind.example', syncOwnerRsvp: 'needs_action' }), [])
    expect([...host.rows.values()][0]!.participants).toEqual([
      { address: 'mara@northwind.example', role: 'from' },
      { address: 'ana@example.com', role: 'guest' },
    ])
    await store.updateEvent('e-1', { syncOwnerRsvp: 'declined' })
    expect(host.rows.size).toBe(0)
  })

  it('a guest the owner added here stays when the provider’s list changes, and is not taken over as a pulled guest', async () => {
    const { sync, store } = syncSetup()
    await store.insertEvent(pulledEvent('e-1'), [mara])
    sync.guests.push(guest('e-1', { id: 'local-1', email: 'boss@acme.example' }))
    await store.replacePulledGuests('e-1', [{ ...mara, rsvp: 'tentative' }, { email: 'boss@acme.example', name: 'Boss', role: 'required', rsvp: 'accepted' }])
    expect(sync.guests.map((g) => [g.email, g.origin, g.rsvp])).toEqual([
      ['boss@acme.example', 'local', 'needs_action'],
      ['mara@northwind.example', 'sync', 'tentative'],
    ])
  })
})

describe('meeting backfill', () => {
  async function seeded() {
    const s = setup()
    // Written past the reporting store: what was there before Calendar reported.
    await s.raw.insertEvent(event('e-1'), [guest('e-1', { email: 'mara@northwind.example' })])
    await s.raw.insertEvent(event('e-2'), [])
    await s.raw.insertEvent(
      event('e-3', { ownerId: 'ben', startsAt: new Date('2026-11-02T09:00:00Z'), endsAt: new Date('2026-11-02T09:30:00Z'), rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3' }),
      [guest('e-3', { memberId: 'ana' })],
    )
    return s
  }

  it('reports every meeting once, flagged as history (no interactions.recorded), idempotently; an event with no one else stays out', async () => {
    const s = await seeded()
    expect(await s.reporter.backfill({ memberUserId: null })).toEqual({ meeting: 4 })
    expect(await s.reporter.backfill({ memberUserId: null })).toEqual({ meeting: 4 })
    expect(s.host.rows.size).toBe(4)
    expect(s.host.recorded).toEqual([])
    expect(s.held().find((r) => r.sourceId === 'e-3/2026-11-02T09:00:00.000Z')!.participants).toEqual([
      { address: 'ben@example.com', role: 'from' },
      { address: 'ana@example.com', role: 'guest' },
    ])
  })

  it('a member’s own run reads only their calendar; an opted-out member’s calendar is not read', async () => {
    const s = await seeded()
    expect(await s.reporter.backfill({ memberUserId: 'ana' })).toEqual({ meeting: 1 })
    expect(s.held().map((r) => r.sourceId)).toEqual(['e-1'])
    s.host.optOut('ben')
    expect(await s.reporter.backfill({ memberUserId: null })).toEqual({ meeting: 1 })
  })

  it('covers events read from a connected calendar: their pulled guests, or someone else organising', async () => {
    const s = setup()
    await s.raw.insertEvent(pulledEvent('g-1', { syncIcalUid: 'u-1@google.com' }), [pulledGuest('g-1', { email: 'mara@northwind.example' })])
    await s.raw.insertEvent(pulledEvent('g-2', { syncOrganizer: 'li@northwind.example', syncIcalUid: 'u-2@google.com', syncOwnerRsvp: 'accepted' }), [])
    await s.raw.insertEvent(pulledEvent('g-3', { syncOrganizer: 'li@northwind.example', syncOwnerRsvp: 'declined' }), [])
    await s.raw.insertEvent(pulledEvent('g-4'), [])
    expect(await s.reporter.backfill({ memberUserId: null })).toEqual({ meeting: 2 })
    expect(s.held().map((r) => [r.sourceId, r.exchangeId])).toEqual([
      ['g-1', 'u-1@google.com'],
      ['g-2', 'u-2@google.com'],
    ])
    expect(s.host.recorded).toEqual([])
  })

  it('pages through a large calendar', async () => {
    const s = setup()
    for (let i = 0; i < MEETING_LEDGER_BATCH + 2; i++) {
      const id = `e-${String(i).padStart(4, '0')}`
      await s.raw.insertEvent(event(id), [guest(id, { email: 'mara@northwind.example' })])
    }
    expect(await s.reporter.backfill({ memberUserId: null })).toEqual({ meeting: MEETING_LEDGER_BATCH + 2 })
    expect(s.host.rows.size).toBe(MEETING_LEDGER_BATCH + 2)
  })
})

describe('the daily pass: a repeating meeting’s year ahead moves on without an edit', () => {
  const DAY = 86_400_000

  it('reports the occurrences the year ahead has reached since, as history (nobody woken); once a day across processes', async () => {
    const s = setup()
    await createEvent(s.deps, user('ana'), { ...timed('2026-11-12', '10:00', '10:30', { rrule: 'FREQ=DAILY' }), attendees: [{ email: 'mara@northwind.example' }] })
    expect(s.host.rows.size).toBe(365)
    expect(s.host.recorded).toHaveLength(365)

    s.clock.now = new Date(NOW.getTime() + 10 * DAY)
    const ran = await meetingHorizonPass({ store: s.raw, reporter: s.reporter, now: s.clock.now })
    expect(ran).toEqual({ series: 1, reported: 365 })
    expect(s.host.rows.size).toBe(375)
    expect([...s.host.rows.values()].map((r) => r.occurredAt.getTime()).sort((a, b) => a - b).at(-1)).toBe(new Date('2027-11-21T09:00:00Z').getTime())
    expect(s.host.recorded).toHaveLength(365)

    // Claimed for the day: a second process (or tick) the same day does nothing.
    expect(await meetingHorizonPass({ store: s.raw, reporter: s.reporter, now: new Date(s.clock.now.getTime() + 3_600_000) })).toBeNull()
    s.clock.now = new Date(s.clock.now.getTime() + MEETING_HORIZON_PASS_EVERY_MS)
    expect(await meetingHorizonPass({ store: s.raw, reporter: s.reporter, now: s.clock.now })).toMatchObject({ series: 1 })
    expect(s.host.rows.size).toBe(376)
  })

  it('reads only series still running that have someone else in them; a member who keeps their calendar out is skipped', async () => {
    const s = setup()
    const reads: string[] = []
    const store = {
      ...s.raw,
      scanSeries: async (...a: Parameters<typeof s.raw.scanSeries>) => {
        const rows = await s.raw.scanSeries(...a)
        reads.push(...rows.map((r) => r.id))
        return rows
      },
    }
    const reporter = meetingReporter({ store, members: s.deps.members, invitationOf: async () => null, ledger: ledgerOver(s.host).ledger, now: () => s.clock.now })
    await s.raw.insertEvent(event('single'), [guest('single', { email: 'mara@northwind.example' })])
    await s.raw.insertEvent(event('ended', { rrule: 'FREQ=DAILY;COUNT=2', recurrenceEndsAt: new Date('2026-11-18T15:00:00Z') }), [guest('ended', { email: 'mara@northwind.example' })])
    await s.raw.insertEvent(event('alone', { rrule: 'FREQ=WEEKLY;BYDAY=TU' }), [])
    await s.raw.insertEvent(event('bens', { ownerId: 'ben', rrule: 'FREQ=WEEKLY;BYDAY=TU' }), [guest('bens', { email: 'mara@northwind.example' })])
    // Tuesdays 14:00Z from 17 November 2026: from 1 December, 53 of them before the year ahead ends.
    await s.raw.insertEvent(event('weekly', { rrule: 'FREQ=WEEKLY;BYDAY=TU' }), [guest('weekly', { email: 'mara@northwind.example' })])
    s.host.optOut('ben')
    s.clock.now = new Date('2026-12-01T00:00:00Z')
    expect(await reporter.carryOn()).toEqual({ series: 1, reported: 53 })
    expect(reads.sort()).toEqual(['alone', 'bens', 'weekly'])
    expect(new Set([...s.host.rows.values()].map((r) => r.sourceId.split('/')[0]))).toEqual(new Set(['weekly']))
  })
})
