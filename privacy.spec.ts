import type { CalendarCallsPort } from './event-calls'
import { describe, expect, it } from 'vitest'
import { createBookingPage, publicBookingView } from './booking'
import { memoryBookingStore } from './booking-store'
import { colleagueChoices, createEvent, freeBusy, getEvent, listCalendar, updateEvent } from './service'
import { agent, fixture, HIDDEN_PERSON, timed, user } from './test-fixtures'

/**
 * Privacy mode (core 30b7a6a5, coreApi 1.4.0): with it on, for every viewer, a member's email is
 * never shown where people are listed or picked, and a hidden person (a member not on the admin's
 * shown list; never the viewer) is left out of people lists and reads "Hidden person" where their
 * name sits on content. Off: exactly as before. Stored data stays as it is.
 */

const NOV = { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }

describe('privacy mode off: as before', () => {
  it('names come from the directory (name, else email), every colleague is a choice', async () => {
    const f = fixture()
    const members = await f.deps.members()
    members[3]!.name = ''
    const e = await createEvent(f.deps, user('ana'), { ...timed('2026-11-16', '10:00', '11:00'), attendees: [{ memberId: 'ben' }] })
    expect(e.attendees.map((a) => a.name)).toEqual(['ben@example.com'])
    expect(await colleagueChoices(f.deps, 'ana')).toEqual([
      { id: 'olga', name: 'Olga Owner' },
      { id: 'adam', name: 'Adam Admin' },
      { id: 'ben', name: 'ben@example.com' },
    ])
  })
})

describe('privacy mode on', () => {
  async function seeded() {
    const f = fixture()
    // Ben owns a company event with Ana as a guest; Olga a busy one.
    await createEvent(f.deps, user('ben'), { ...timed('2026-11-16', '10:00', '11:00', { title: 'Standup', visibility: 'company' }), attendees: [{ memberId: 'ana' }] })
    await createEvent(f.deps, user('olga'), timed('2026-11-16', '12:00', '13:00', { title: 'Board' }))
    // Olga and Ana are shown; Adam and Ben are hidden.
    f.setPrivacy(true, ['olga', 'ana'])
    return f
  }

  it('the colleague picker leaves hidden people out and never falls back to an email', async () => {
    const f = await seeded()
    const members = await f.deps.members()
    members[0]!.name = ''
    expect(await colleagueChoices(f.deps, 'ana')).toEqual([{ id: 'olga', name: 'Unnamed' }])
    // The viewer is never hidden from themself; the others hidden to them stay hidden.
    expect((await colleagueChoices(f.deps, 'ben')).map((m) => m.id)).toEqual(['olga', 'ana'])
  })

  it('a hidden organiser reads "Hidden person" on their event and on colleague events; a shown one keeps their name', async () => {
    const f = await seeded()
    const occ = await listCalendar(f.deps, user('ana'), NOV)
    const standup = occ.find((o) => o.title === 'Standup')!
    expect(standup.ownerName).toBe(HIDDEN_PERSON)
    expect(standup.event!.ownerName).toBe(HIDDEN_PERSON)
    expect(standup.event!.attendees).toEqual([{ memberId: 'ana', email: null, name: 'Ana Lind', role: 'required', rsvp: 'needs_action' }])
    expect(occ.find((o) => o.title === 'Busy')!.ownerName).toBe('Olga Owner')
    // The organiser themself sees their own name.
    const own = (await listCalendar(f.deps, user('ben'), NOV)).find((o) => o.title === 'Standup')!
    expect(own.ownerName).toBe('Ben Ode')
  })

  it('a hidden member guest reads "Hidden person" (without an email); editing keeps them on the event', async () => {
    const f = await seeded()
    const e = await createEvent(f.deps, user('ana'), { ...timed('2026-11-17', '10:00', '11:00'), attendees: [{ memberId: 'ben' }, { email: 'mara@northwind.example', name: 'Mara' }] })
    expect(e.attendees.map((a) => [a.memberId, a.email, a.name])).toEqual([
      ['ben', null, HIDDEN_PERSON],
      [null, 'mara@northwind.example', 'Mara'],
    ])
    expect((await getEvent(f.deps, user('ana'), e.id)).attendees[0]!.name).toBe(HIDDEN_PERSON)
    const changed = await updateEvent(f.deps, user('ana'), e.id, { title: 'Renamed' })
    expect(changed.attendees.map((a) => a.memberId)).toEqual(['ben', null])
    // Stored data is untouched: with the mode off the real name is back.
    f.setPrivacy(false)
    expect((await getEvent(f.deps, user('ana'), e.id)).attendees[0]!.name).toBe('Ben Ode')
  })

  it('free/busy names a hidden person "Hidden person", for people and the agent alike', async () => {
    const f = await seeded()
    const [ben, olga] = await freeBusy(f.deps, user('ana'), { memberIds: ['ben', 'olga'], ...NOV })
    expect([ben!.name, olga!.name]).toEqual([HIDDEN_PERSON, 'Olga Owner'])
    expect(ben!.blocks).toHaveLength(1)
    const [asAgent] = await freeBusy(f.deps, agent, { memberIds: ['ana'], ...NOV })
    // No viewer: nobody is "themself", Ana is shown.
    expect(asAgent!.name).toBe('Ana Lind')
    expect((await freeBusy(f.deps, agent, { memberIds: ['ben'], ...NOV }))[0]!.name).toBe(HIDDEN_PERSON)
  })

  it('a hidden host reads "Hidden person" on their public booking page; a shown host keeps their name', async () => {
    const f = fixture()
    const calls: CalendarCallsPort = {
      book: async () => ({ callId: 'c', invited: 0 }),
      canJoin: async () => true,
      invite: async () => ({ invited: 0 }),
      reschedule: async () => {},
      cancel: async () => 'cancelled' as const,
      notes: async () => ({ recap: { readable: false as const }, transcript: { readable: false as const } }),
    }
    f.deps.calls = calls
    const slugs = ['slug-of-ben-0123456789', 'slug-of-ana-0123456789']
    const d = { calendar: f.deps, bookings: memoryBookingStore(), newSlug: () => slugs.shift()! }
    const window = { title: 'Intro call', durationMinutes: 30, windows: [{ weekday: 0, start: '10:00', end: '12:00' }], timeZone: 'Europe/Berlin', horizonDays: 7 }
    await createBookingPage(d, user('ben'), window)
    await createBookingPage(d, user('ana'), window)
    f.setPrivacy(true, ['ana'])
    expect((await publicBookingView(d, 'slug-of-ben-0123456789')).hostName).toBe(HIDDEN_PERSON)
    expect((await publicBookingView(d, 'slug-of-ana-0123456789')).hostName).toBe('Ana Lind')
    f.setPrivacy(false)
    expect((await publicBookingView(d, 'slug-of-ben-0123456789')).hostName).toBe('Ben Ode')
  })
})
