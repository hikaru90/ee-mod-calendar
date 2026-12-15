import type { AttendeeRow, EventRow } from './store'
import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CalendarDb } from './db'
import * as schema from './schema'
import { dbCalendarStore } from './db-store'
import { applyCalendarMigrations } from './pg-test-migrations'
import { dbSyncStore } from './sync/db-store'
import { createEvent, deleteEvent, freeBusy, listCalendar, updateEvent, type CalendarDeps } from './service'
import { privacyView } from './test-fixtures'

/**
 * The DB store against real Postgres (the test DB, :5433). Needs DATABASE_URL
 * with the core's migrations applied (0138); this repo's own are applied here
 * (pg-test-migrations.ts). Skipped without it. Member ids carry a
 * per-run tag so parallel runs never see each other's events.
 */

const url = process.env.DATABASE_URL?.trim()

describe.skipIf(!url)('calendar store (Postgres)', () => {
  let sql: postgres.Sql
  let db: CalendarDb
  const run = `pg-spec-${randomUUID()}`
  const ana = `${run}-ana`
  const ben = `${run}-ben`
  const cara = `${run}-cara`
  const dan = `${run}-dan`

  beforeAll(async () => {
    sql = postgres(url!, { prepare: false, max: 2, onnotice: () => {} })
    db = drizzle(sql, { schema })
    // This repo's migrations on the core's tables (module migration 0001: guests read from a provider, passes).
    await applyCalendarMigrations(sql)
  })

  afterAll(async () => {
    await sql`delete from calendar_events where owner_id in (${ana}, ${ben})`
    await sql`delete from calendar_preferences where member_id in (${ana}, ${ben}, ${cara}, ${dan})`
    await sql`delete from calendar_passes where name = ${run}`
    await sql.end()
  })

  const deps = (): CalendarDeps => ({
    store: dbCalendarStore(db),
    members: async () => [
      { id: ana, name: 'Ana Lind', email: 'ana@example.com' },
      { id: ben, name: 'Ben Ode', email: 'ben@example.com' },
    ],
    roleOf: async (id) => (id === ana || id === ben ? 'member' : null),
    privacy: async (viewerId) => privacyView({ on: false, shown: [] }, [], viewerId),
    audit: async () => {},
  })
  const asAna = { kind: 'user' as const, userId: ana }
  const asBen = { kind: 'user' as const, userId: ben }
  const NOV = { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }

  const row = (over: Partial<EventRow> = {}): EventRow => {
    const at = new Date()
    return {
      id: randomUUID(),
      ownerId: ana,
      title: 'Planning',
      notes: null,
      startsAt: new Date('2026-11-16T09:00:00Z'),
      endsAt: new Date('2026-11-16T10:00:00Z'),
      timeZone: 'Europe/Berlin',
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
      createdBy: ana,
      createdAt: at,
      updatedAt: at,
      ...over,
    }
  }

  it('round-trips an event with guests and exdates; deleting it deletes them', async () => {
    const store = dbCalendarStore(db)
    const e = row({ rrule: 'FREQ=DAILY', exdates: [new Date('2026-11-17T09:00:00Z')] })
    const guest: AttendeeRow = {
      id: randomUUID(),
      eventId: e.id,
      memberId: null,
      email: 'mara@northwind.example',
      name: 'Mara',
      role: 'required',
      rsvp: 'needs_action',
      origin: 'local',
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    await store.insertEvent(e, [guest])
    const back = await store.getEvent(e.id)
    expect(back?.exdates.map((d) => d.toISOString())).toEqual(['2026-11-17T09:00:00.000Z'])
    expect(back?.startsAt.toISOString()).toBe('2026-11-16T09:00:00.000Z')
    expect(await store.attendees([e.id])).toMatchObject([{ email: 'mara@northwind.example', rsvp: 'needs_action' }])
    await store.deleteEvent(e.id)
    expect(await store.getEvent(e.id)).toBeNull()
    expect(await store.attendees([e.id])).toEqual([])
  })

  it('the database refuses what the service never writes', async () => {
    const store = dbCalendarStore(db)
    await expect(store.insertEvent(row({ visibility: 'secret' as never }), [])).rejects.toThrow()
    await expect(store.insertEvent(row({ endsAt: new Date('2026-11-16T08:00:00Z') }), [])).rejects.toThrow()
    await expect(store.insertEvent(row({ recurrenceId: randomUUID() }), [])).rejects.toThrow()
  })

  it('the service flows run the same over Postgres: guests, series, one changed instance, availability', async () => {
    const d = deps()
    const meeting = await createEvent(d, asAna, {
      title: 'Offsite plan',
      allDay: false,
      start: '2026-11-18T14:00',
      end: '2026-11-18T15:00',
      timeZone: 'Europe/Berlin',
      visibility: 'private',
      attendees: [{ memberId: ben }, { email: 'mara@northwind.example' }],
    })
    const series = await createEvent(d, asAna, {
      title: 'Standup',
      allDay: false,
      start: '2026-11-02T10:00',
      end: '2026-11-02T10:30',
      timeZone: 'Europe/Berlin',
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
    })
    await updateEvent(d, asAna, series.id, { title: 'Standup (moved)', allDay: false, start: '2026-11-10T15:00', end: '2026-11-10T15:30', timeZone: 'Europe/Berlin' }, {
      occurrenceStart: '2026-11-09T09:00:00.000Z',
    })
    await deleteEvent(d, asAna, series.id, { occurrenceStart: '2026-11-16T09:00:00.000Z' })

    expect((await listCalendar(d, asAna, NOV)).map((o) => [o.start, o.title])).toEqual([
      ['2026-11-02T09:00:00.000Z', 'Standup'],
      ['2026-11-10T14:00:00.000Z', 'Standup (moved)'],
      ['2026-11-18T13:00:00.000Z', 'Offsite plan'],
      ['2026-11-23T09:00:00.000Z', 'Standup'],
      ['2026-11-30T09:00:00.000Z', 'Standup'],
    ])
    // Ben is a guest: the private event is on his calendar in full.
    expect((await listCalendar(d, asBen, NOV)).filter((o) => o.view === 'full').map((o) => [o.title, o.event?.id, o.event?.canEdit])).toEqual([['Offsite plan', meeting.id, false]])
    // A range holding only the moved instance's original Monday is empty for Ana.
    expect(await listCalendar(d, asAna, { from: '2026-11-09T00:00:00Z', to: '2026-11-10T00:00:00Z' })).toEqual([])
    const [a, b] = await freeBusy(d, asBen, { memberIds: [ana, ben], from: '2026-11-18T00:00:00Z', to: '2026-11-19T00:00:00Z' })
    expect(a.blocks).toEqual([{ start: '2026-11-18T13:00:00.000Z', end: '2026-11-18T14:00:00.000Z', allDay: false, kind: 'out_of_office', title: null }])
    expect(b.blocks).toEqual(a.blocks)
  })

  it('keeps one default visibility per member', async () => {
    const store = dbCalendarStore(db)
    expect(await store.defaultVisibility(ben)).toBeNull()
    await store.setDefaultVisibility(ben, 'private', new Date())
    await store.setDefaultVisibility(ben, 'company', new Date())
    expect(await store.defaultVisibility(ben)).toBe('company')
  })

  it('keeps week numbers per member, apart from the default visibility', async () => {
    const store = dbCalendarStore(db)
    expect(await store.weekNumbers(ana)).toBeNull()
    // A member with no preferences yet: week numbers on, the default visibility at its default.
    await store.setWeekNumbers(ana, true, new Date())
    expect(await store.weekNumbers(ana)).toBe(true)
    expect(await store.defaultVisibility(ana)).toBe('busy')
    await store.setDefaultVisibility(ana, 'private', new Date())
    expect(await store.weekNumbers(ana)).toBe(true)
    await store.setWeekNumbers(ana, false, new Date())
    expect(await store.weekNumbers(ana)).toBe(false)
    expect(await store.defaultVisibility(ana)).toBe('private')
  })

  it('keeps the full-week switch per member and one set of work days for the company', async () => {
    const store = dbCalendarStore(db)
    expect(await store.fullWeek(`${ana}-week`)).toBeNull()
    await store.setFullWeek(ana, true, new Date())
    expect(await store.fullWeek(ana)).toBe(true)
    expect(await store.showColleagues(`${ana}-colleagues`)).toBeNull()
    await store.setShowColleagues(ana, false, new Date())
    expect(await store.showColleagues(ana)).toBe(false)
    expect(await store.fullWeek(ana)).toBe(true)
    const before = await store.workDays()
    await store.setWorkDays(['TU', 'SA'], ana, new Date())
    await store.setWorkDays(['MO', 'SU'], ana, new Date())
    expect(await store.workDays()).toEqual(['MO', 'SU'])
    if (before) await store.setWorkDays(before, ana, new Date())
    else await sql`delete from calendar_company_settings`
  })

  it('keeps each member’s reminder lead (absent until chosen, 10 for a row made by another setting, null = off)', async () => {
    const store = dbCalendarStore(db)
    expect(await store.reminderMinutes([cara, dan])).toEqual(new Map())
    await store.setReminderMinutes(cara, 30, new Date())
    await store.setDefaultVisibility(dan, 'busy', new Date())
    expect(await store.reminderMinutes([cara, dan])).toEqual(new Map([[cara, 30], [dan, 10]]))
    await store.setReminderMinutes(dan, null, new Date())
    expect((await store.reminderMinutes([dan])).get(dan)).toBeNull()
  })

  it('claims a reminder once; a released claim can be claimed again; deleting the event drops its claims', async () => {
    const store = dbCalendarStore(db)
    const e = await createEvent(deps(), { kind: 'user', userId: ana }, {
      title: 'Call',
      allDay: false,
      start: '2026-11-16T10:00',
      end: '2026-11-16T11:00',
      timeZone: 'Europe/Berlin',
    })
    const key = { eventId: e.id, occurrenceStart: new Date(e.start), memberId: ana }
    expect(await store.claimReminder(key, new Date())).toBe(true)
    expect(await store.claimReminder(key, new Date())).toBe(false)
    await store.releaseReminder(key)
    expect(await store.claimReminder(key, new Date())).toBe(true)
    expect(await store.pruneReminders(new Date('2026-11-16T08:00:00Z'))).toBe(0)
    await store.deleteEvent(e.id)
    const [{ n }] = await sql`select count(*)::int as n from calendar_reminders_sent where event_id = ${e.id}`
    expect(n).toBe(0)
  })

  it('a pulled event keeps the provider’s guests (origin sync) apart from the ones added here; the same list writes nothing', async () => {
    const sync = dbSyncStore(db)
    const store = dbCalendarStore(db)
    const e = row({ source: 'google', externalId: `g-${run}`, syncOrganizer: 'mara@northwind.example', syncIcalUid: `${run}@google.com`, syncOwnerRsvp: 'tentative' })
    const mara = { email: 'mara@northwind.example', name: 'Mara Voss', role: 'required' as const, rsvp: 'accepted' as const }
    await sync.insertEvent(e, [mara, { ...mara }])
    expect(await store.getEvent(e.id)).toMatchObject({ syncOrganizer: 'mara@northwind.example', syncIcalUid: `${run}@google.com`, syncOwnerRsvp: 'tentative' })
    expect(await store.attendees([e.id])).toMatchObject([{ email: 'mara@northwind.example', origin: 'sync' }])
    expect(await sync.replacePulledGuests(e.id, [mara])).toBe(false)

    const at = new Date()
    await store.replaceAttendees(e.id, [
      ...(await store.attendees([e.id])),
      { id: randomUUID(), eventId: e.id, memberId: null, email: 'boss@acme.example', name: null, role: 'required', rsvp: 'needs_action', origin: 'local', createdAt: at, updatedAt: at },
    ])
    const li = { email: 'li@northwind.example', name: null, role: 'optional' as const, rsvp: 'needs_action' as const }
    expect(await sync.replacePulledGuests(e.id, [li, { email: 'boss@acme.example', name: 'Boss', role: 'required', rsvp: 'accepted' }])).toBe(true)
    const after = (await store.attendees([e.id])).map((g) => [g.email, g.origin, g.rsvp]).sort()
    expect(after).toEqual([
      ['boss@acme.example', 'local', 'needs_action'],
      ['li@northwind.example', 'sync', 'needs_action'],
    ])
    await store.deleteEvent(e.id)
  })

  it('lists the series still running after a time; a pass is claimed once per period', async () => {
    const store = dbCalendarStore(db)
    const open = row({ rrule: 'FREQ=WEEKLY' })
    const ended = row({ rrule: 'FREQ=DAILY;COUNT=2', recurrenceEndsAt: new Date('2026-11-17T10:00:00Z') })
    await store.insertEvent(open, [])
    await store.insertEvent(ended, [])
    await store.insertEvent(row(), [])
    const seen: string[] = []
    for (let after: string | null = null; ; ) {
      const page = await store.scanSeries(new Date('2026-12-01T00:00:00Z'), after, 500)
      seen.push(...page.map((e) => e.id))
      if (page.length < 500) break
      after = page.at(-1)!.id
    }
    expect(seen).toContain(open.id)
    expect(seen).not.toContain(ended.id)

    const t0 = new Date('2026-12-01T03:00:00Z')
    expect(await store.claimPass(run, t0, 86_400_000)).toBe(true)
    expect(await store.claimPass(run, new Date(t0.getTime() + 3_600_000), 86_400_000)).toBe(false)
    expect(await store.claimPass(run, new Date(t0.getTime() + 86_400_000), 86_400_000)).toBe(true)
  })
})
