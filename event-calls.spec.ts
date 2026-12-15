import type { CalendarCallsPort, CallBooking } from './event-calls'
import { describe, expect, it } from 'vitest'
import { CalendarError } from './errors'
import { addCall, createEventWithCall, inviteToCall, placeCallEvent, removeCall } from './event-calls'
import { createEvent, deleteEvent, getEvent, listCalendar, updateEvent } from './service'
import { agent, fixture, timed, user } from './test-fixtures'

/** Calls as the calendar reaches them: books meetings, knows which calls a person is in. */
function fakeCalls(opts: { refuse?: string } = {}) {
  const booked: Array<CallBooking & { userId: string }> = []
  const invites: Array<{ userId: string; callId: string; guests: string[]; timeZone: string }> = []
  const joinable = new Map<string, Set<string>>([['call-of-ben', new Set(['ben', 'ana'])]])
  const port: CalendarCallsPort = {
    async book(userId, input) {
      if (opts.refuse) throw new CalendarError('invalid', opts.refuse)
      booked.push({ userId, ...input })
      const callId = `call-${booked.length}`
      joinable.set(callId, new Set([userId, ...input.memberIds]))
      return { callId, invited: input.guests.length }
    },
    async canJoin(userId, callId) {
      return joinable.get(callId)?.has(userId) ?? false
    },
    async invite(userId, callId, input) {
      if (opts.refuse) throw new CalendarError('invalid', opts.refuse)
      invites.push({ userId, callId, ...input })
      return { invited: input.guests.length }
    },
  }
  return { port, booked, invites }
}

function setup(opts: { refuse?: string } = {}) {
  const f = fixture()
  const calls = fakeCalls(opts)
  f.deps.calls = calls.port
  return { ...f, ...calls }
}

describe('a call on an event', () => {
  it('Add a call books a meeting for the event’s time with its guests: colleagues join, people outside get the link', async () => {
    const { deps, booked, events } = setup()
    const e = await createEvent(
      deps,
      user('ana'),
      timed('2026-11-16', '10:00', '10:45', { title: 'Customer call', attendees: [{ memberId: 'ben' }, { email: 'mara@client.example', name: 'Mara' }] }),
    )
    const withCall = await addCall(deps, user('ana'), e.id, {})
    expect(booked).toEqual([
      {
        userId: 'ana',
        title: 'Customer call',
        startsAt: new Date('2026-11-16T09:00:00Z'),
        durationMinutes: 45,
        memberIds: ['ben'],
        guests: ['mara@client.example'],
        timeZone: 'Europe/Berlin',
        externalUrl: null,
      },
    ])
    expect(withCall).toMatchObject({ callId: 'call-1', joinUrl: '/calls/call-1' })
    // Guests see the call too, and join from the event.
    expect((await getEvent(deps, user('ben'), e.id)).joinUrl).toBe('/calls/call-1')
    expect(events.at(-1)).toEqual({ type: 'calendar.call_added', principalId: 'ana', payload: { id: e.id, booked: true, invited: 1 } })
  })

  it('takes another provider’s link (Zoom, Teams …) as the call', async () => {
    const { deps, booked } = setup()
    const e = await createEvent(deps, user('ana'), timed('2026-11-16', '10:00', '11:00', { attendees: [{ memberId: 'ben' }] }))
    await addCall(deps, user('ana'), e.id, { externalUrl: 'https://zoom.example/j/1' })
    expect(booked[0]).toMatchObject({ externalUrl: 'https://zoom.example/j/1', durationMinutes: 60 })
  })

  it('links a call the person is already in instead of booking one', async () => {
    const { deps, booked, events } = setup()
    const e = await createEvent(deps, user('ana'), timed('2026-11-16', '10:00', '11:00'))
    expect((await addCall(deps, user('ana'), e.id, { callId: 'call-of-ben' })).callId).toBe('call-of-ben')
    expect(booked).toEqual([])
    expect(events.at(-1)?.payload).toEqual({ id: e.id, booked: false, invited: 0 })
    const other = await createEvent(deps, user('ana'), timed('2026-11-17', '10:00', '11:00'))
    await expect(addCall(deps, user('ana'), other.id, { callId: 'someone-elses' })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('only the owner adds one, to a timed event that does not repeat and has none yet', async () => {
    const { deps } = setup()
    const e = await createEvent(deps, user('ana'), timed('2026-11-16', '10:00', '11:00', { attendees: [{ memberId: 'ben' }] }))
    await expect(addCall(deps, user('ben'), e.id, {})).rejects.toMatchObject({ code: 'forbidden' })
    await expect(addCall(deps, agent, e.id, {})).rejects.toMatchObject({ code: 'not_found' })
    await addCall(deps, user('ana'), e.id, {})
    await expect(addCall(deps, user('ana'), e.id, {})).rejects.toMatchObject({ code: 'invalid', message: expect.stringMatching(/already has a call/) })
    const allDay = await createEvent(deps, user('ana'), { title: 'Offsite', allDay: true, start: '2026-11-18', end: '2026-11-18', timeZone: 'Europe/Berlin', attendees: [{ memberId: 'ben' }] })
    await expect(addCall(deps, user('ana'), allDay.id, {})).rejects.toMatchObject({ code: 'invalid' })
    const series = await createEvent(deps, user('ana'), timed('2026-11-16', '12:00', '13:00', { rrule: 'FREQ=WEEKLY', attendees: [{ memberId: 'ben' }] }))
    await expect(addCall(deps, user('ana'), series.id, {})).rejects.toMatchObject({ code: 'invalid', message: expect.stringMatching(/repeating/) })
  })

  it('a booked call needs someone to call', async () => {
    const { deps, booked } = setup()
    const e = await createEvent(deps, user('ana'), timed('2026-11-16', '10:00', '11:00'))
    await expect(addCall(deps, user('ana'), e.id, {})).rejects.toMatchObject({ code: 'invalid', message: expect.stringMatching(/guest/) })
    expect(booked).toEqual([])
  })

  it('fails loud without Calls wired', async () => {
    const { deps } = fixture()
    const e = await createEvent(deps, user('ana'), timed('2026-11-16', '10:00', '11:00', { attendees: [{ memberId: 'ben' }] }))
    await expect(addCall(deps, user('ana'), e.id, {})).rejects.toThrow(/Calls/)
  })

  it('Remove call takes it off the event (the meeting itself stays booked)', async () => {
    const { deps, events } = setup()
    const e = await createEvent(deps, user('ana'), timed('2026-11-16', '10:00', '11:00', { attendees: [{ memberId: 'ben' }] }))
    await addCall(deps, user('ana'), e.id, {})
    await expect(removeCall(deps, user('ben'), e.id)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await removeCall(deps, user('ana'), e.id)).toMatchObject({ callId: null, joinUrl: null })
    expect(events.at(-1)).toEqual({ type: 'calendar.call_removed', principalId: 'ana', payload: { id: e.id } })
    await expect(removeCall(deps, user('ana'), e.id)).rejects.toMatchObject({ code: 'invalid' })
  })

  it('an event with a call keeps its time: moving it asks to remove the call first; other changes are fine', async () => {
    const { deps } = setup()
    const e = await createEvent(deps, user('ana'), timed('2026-11-16', '10:00', '11:00', { attendees: [{ memberId: 'ben' }] }))
    await addCall(deps, user('ana'), e.id, {})
    const same = { allDay: false, start: '2026-11-16T10:00', end: '2026-11-16T11:00', timeZone: 'Europe/Berlin' }
    // The dialog always sends the time: unchanged, it saves.
    expect((await updateEvent(deps, user('ana'), e.id, { ...same, title: 'Renamed' })).callId).toBe('call-1')
    await expect(updateEvent(deps, user('ana'), e.id, { ...same, start: '2026-11-16T12:00', end: '2026-11-16T13:00' })).rejects.toMatchObject({
      code: 'invalid',
      message: expect.stringMatching(/remove the call/i),
    })
    await expect(updateEvent(deps, user('ana'), e.id, { rrule: 'FREQ=WEEKLY' })).rejects.toMatchObject({ code: 'invalid' })
    // Deleting the event takes the call link with it.
    await deleteEvent(deps, user('ana'), e.id)
  })

  it('a new event with a call: made and booked together, or not at all', async () => {
    const { deps } = setup()
    const input = timed('2026-11-16', '10:00', '11:00', { attendees: [{ memberId: 'ben' }] })
    expect((await createEventWithCall(deps, user('ana'), input, {})).joinUrl).toBe('/calls/call-1')

    const refused = setup({ refuse: 'Calls are not set up on this server' })
    await expect(createEventWithCall(refused.deps, user('ana'), input, {})).rejects.toThrow(/not set up/)
    const nov = { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }
    expect(await listCalendar(refused.deps, user('ana'), nov)).toEqual([])
    expect(refused.events.map((e) => e.type)).toEqual(['calendar.event_created', 'calendar.event_deleted'])
  })

  it('a new event with a call books its agenda (itinerary) with the meeting; a linked call keeps its own', async () => {
    const { deps, booked } = setup()
    const input = timed('2026-11-16', '10:00', '11:00', { attendees: [{ memberId: 'ben' }] })
    const agenda = [
      { title: 'Intro', plannedMinutes: 5 },
      { title: 'Roadmap', plannedMinutes: null },
    ]
    await createEventWithCall(deps, user('ana'), input, { agenda })
    expect(booked[0]?.agenda).toEqual(agenda)

    // No points: no agenda on the booking.
    await createEventWithCall(deps, user('ana'), input, { agenda: [] })
    expect(booked[1]).not.toHaveProperty('agenda')

    const e = await createEvent(deps, user('ana'), input)
    await expect(addCall(deps, user('ana'), e.id, { callId: 'call-of-ben', agenda })).rejects.toMatchObject({
      code: 'invalid',
      message: expect.stringMatching(/own agenda/),
    })
  })
})

describe('sending the meeting link to people outside the company (calendar.invite_to_call)', () => {
  it('adding an outside guest to an event with a call (the event dialog) sends them the link too', async () => {
    const { deps, invites } = setup()
    const e = await createEvent(deps, user('ana'), timed('2026-11-16', '10:00', '10:45', { attendees: [{ memberId: 'ben' }] }))
    await addCall(deps, user('ana'), e.id, {})
    await updateEvent(deps, user('ana'), e.id, { attendees: [{ memberId: 'ben' }, { email: 'tom@partner.example' }] })
    expect(invites).toEqual([{ userId: 'ana', callId: 'call-1', guests: ['tom@partner.example'], timeZone: 'Europe/Berlin' }])
    await updateEvent(deps, user('ana'), e.id, { title: 'Renamed' })
    expect(invites).toHaveLength(1)
  })

  it('an event with a call: the newcomers become guests and get the link; an address already a guest is skipped', async () => {
    const { deps, invites, events } = setup()
    const e = await createEvent(deps, user('ana'), timed('2026-11-16', '10:00', '10:45', { attendees: [{ email: 'mara@client.example' }] }))
    await addCall(deps, user('ana'), e.id, {})
    const out = await inviteToCall(deps, user('ana'), e.id, { guests: [{ email: 'Mara@client.example' }, { email: 'tom@partner.example', name: 'Tom' }] })
    expect(invites).toEqual([{ userId: 'ana', callId: 'call-1', guests: ['tom@partner.example'], timeZone: 'Europe/Berlin' }])
    expect(out.invited).toBe(1)
    expect(out.event.attendees.map((a) => a.email).sort()).toEqual(['mara@client.example', 'tom@partner.example'])
    expect(events.at(-1)).toEqual({ type: 'calendar.call_guests_invited', principalId: 'ana', payload: { id: e.id, invited: 1 } })
  })

  it('an event without a call: one is booked for its slot with the new guests', async () => {
    const { deps, booked } = setup()
    const e = await createEvent(deps, user('ana'), timed('2026-11-16', '10:00', '11:00'))
    const out = await inviteToCall(deps, user('ana'), e.id, { guests: [{ email: 'tom@partner.example' }] })
    expect(booked[0]).toMatchObject({ guests: ['tom@partner.example'], memberIds: [] })
    expect(out.event.callId).toBe('call-1')
    expect(out.invited).toBe(1)
  })

  it('when Calls refuses, the guest list is put back; only the owner sends; at least one address', async () => {
    const { deps } = setup({ refuse: 'Calls is not set up.' })
    const e = await createEvent(deps, user('ana'), timed('2026-11-16', '10:00', '11:00', { attendees: [{ memberId: 'ben' }] }))
    await expect(inviteToCall(deps, user('ana'), e.id, { guests: [{ email: 'tom@partner.example' }] })).rejects.toThrow(/not set up/)
    expect((await getEvent(deps, user('ana'), e.id)).attendees.map((a) => a.email)).toEqual([null])
    await expect(inviteToCall(deps, user('ben'), e.id, { guests: [{ email: 'x@y.example' }] })).rejects.toBeInstanceOf(CalendarError)
    await expect(inviteToCall(deps, user('ana'), e.id, { guests: [] })).rejects.toThrow(/at least one/)
  })
})

describe('a call set up in Calls lands in the calendar (wish 1f63200c)', () => {
  it('becomes an event of whoever set it up, carrying the call (its Join), with the invited colleagues as guests', async () => {
    const { deps } = setup()
    const e = await placeCallEvent(deps, 'ana', {
      callId: 'call-of-ben',
      title: 'Weekly sync',
      startsAt: new Date('2026-11-16T09:00:00Z'),
      endsAt: new Date('2026-11-16T09:30:00Z'),
      timeZone: 'Europe/Berlin',
      memberIds: ['ben'],
    })
    expect(e).toMatchObject({ ownerId: 'ana', title: 'Weekly sync', localStart: '2026-11-16T10:00', localEnd: '2026-11-16T10:30', callId: 'call-of-ben' })
    expect(e.joinUrl).not.toBeNull()
    expect(e.attendees.map((a) => a.memberId)).toEqual(['ben'])
    const bens = await listCalendar(deps, user('ben'), { from: '2026-11-16T00:00:00Z', to: '2026-11-17T00:00:00Z' })
    expect(bens.map((o) => o.event?.callId)).toEqual(['call-of-ben'])
  })

  it('only for a call the person is in', async () => {
    const { deps } = setup()
    await expect(
      placeCallEvent(deps, 'ana', {
        callId: 'call-of-cat',
        title: 'X',
        startsAt: new Date('2026-11-16T09:00:00Z'),
        endsAt: new Date('2026-11-16T09:30:00Z'),
        timeZone: 'Europe/Berlin',
        memberIds: [],
      }),
    ).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('guests read from a connected Google / Microsoft calendar are never mailed by Calendar', () => {
  /** Ana's event as calendar sync stores a pulled meeting: source google, the provider's guests of origin `sync`. */
  async function pulledMeeting(s: ReturnType<typeof setup>, emails: string[]) {
    const e = await createEvent(s.deps, user('ana'), timed('2026-11-16', '10:00', '10:45', { title: 'Northwind sync' }))
    const row = s.store.events.get(e.id)!
    s.store.events.set(e.id, { ...row, source: 'google', externalId: 'g-1', syncExternalId: 'g-1', syncOrganizer: 'mara@northwind.example', syncIcalUid: 'g-1@google.com' })
    for (const [i, email] of emails.entries()) {
      s.store.guests.set(`pulled-${i}`, {
        id: `pulled-${i}`,
        eventId: e.id,
        memberId: null,
        email,
        name: null,
        role: 'required',
        rsvp: 'accepted',
        origin: 'sync',
        createdAt: new Date('2026-11-01T00:00:00Z'),
        updatedAt: new Date('2026-11-01T00:00:00Z'),
      })
    }
    return e.id
  }
  const origins = (s: ReturnType<typeof setup>) => [...s.store.guests.values()].map((g) => [g.email, g.origin]).sort()

  it('Add a call to a pulled meeting with only its provider’s guests books nothing and says why', async () => {
    const s = setup()
    const id = await pulledMeeting(s, ['mara@northwind.example', 'li@northwind.example'])
    await expect(addCall(s.deps, user('ana'), id, {})).rejects.toThrow(/connected calendar/)
    expect(s.booked).toEqual([])
  })

  it('a guest added here gets the call link; the provider’s guests, kept through the edit, do not', async () => {
    const s = setup()
    const id = await pulledMeeting(s, ['mara@northwind.example'])
    // The event dialog saves the whole list: the pulled guest as it is, plus one added here.
    await updateEvent(s.deps, user('ana'), id, { attendees: [{ email: 'mara@northwind.example' }, { email: 'tom@partner.example' }] })
    expect(origins(s)).toEqual([
      ['mara@northwind.example', 'sync'],
      ['tom@partner.example', 'local'],
    ])
    const withCall = await addCall(s.deps, user('ana'), id, {})
    expect(s.booked.map((b) => b.guests)).toEqual([['tom@partner.example']])
    expect(withCall.callId).toBe('call-1')
    // A later save that adds someone mails only them, never the pulled guest.
    await updateEvent(s.deps, user('ana'), id, { attendees: [{ email: 'mara@northwind.example' }, { email: 'tom@partner.example' }, { email: 'li@partner.example' }] })
    expect(s.invites).toEqual([{ userId: 'ana', callId: 'call-1', guests: ['li@partner.example'], timeZone: 'Europe/Berlin' }])
  })

  it('Invite to call on a pulled meeting books the call for the addresses given, counting only them', async () => {
    const s = setup()
    const id = await pulledMeeting(s, ['mara@northwind.example', 'li@northwind.example'])
    const out = await inviteToCall(s.deps, user('ana'), id, { guests: [{ email: 'tom@partner.example' }] })
    expect(s.booked[0]).toMatchObject({ guests: ['tom@partner.example'], memberIds: [] })
    expect(out.invited).toBe(1)
    expect(origins(s)).toEqual([
      ['li@northwind.example', 'sync'],
      ['mara@northwind.example', 'sync'],
      ['tom@partner.example', 'local'],
    ])
  })
})
