import type { CalendarCallsPort, CallBooking } from './event-calls'
import { describe, expect, it } from 'vitest'
import { bookSlot, createBookingPage, listBookingPages, listBookings, publicBookingView, updateBookingPage } from './booking'
import { memoryBookingStore } from './booking-store'
import { CalendarError } from './errors'
import { createEvent, getEvent } from './service'
import { agent, fixture, timed, user } from './test-fixtures'

const SLUG = 'slug-of-ana-0123456789'

function setup(opts: { refuse?: string } = {}) {
  const f = fixture()
  const booked: Array<CallBooking & { userId: string }> = []
  const calls: CalendarCallsPort = {
    async book(userId, input) {
      if (opts.refuse) throw CalendarError.said('upstream', opts.refuse)
      booked.push({ userId, ...input })
      return { callId: `call-${booked.length}`, invited: input.guests.length }
    },
    async canJoin() {
      return true
    },
    async invite(_u, _c, input) {
      return { invited: input.guests.length }
    },
    async reschedule() {},
    async cancel() {
      return 'cancelled'
    },
    async notes() {
      return { recap: { readable: false }, transcript: { readable: false } }
    },
  }
  f.deps.calls = calls
  const bookings = memoryBookingStore()
  const d = { calendar: f.deps, bookings, newSlug: () => SLUG }
  return { ...f, d, booked }
}

/** Mondays 10–12 in Berlin, 30-minute slots, a week ahead. */
const mondays = { title: 'Intro call', durationMinutes: 30, windows: [{ weekday: 0, start: '10:00', end: '12:00' }], timeZone: 'Europe/Berlin', horizonDays: 7 }

describe('booking pages', () => {
  it('a member makes a page; it lists with its public link', async () => {
    const { d, events } = setup()
    const page = await createBookingPage(d, user('ana'), mondays)
    expect(page).toMatchObject({ title: 'Intro call', durationMinutes: 30, active: true, path: `/book/${SLUG}`, noticeMinutes: 120 })
    expect(await listBookingPages(d, user('ana'))).toHaveLength(1)
    expect(await listBookingPages(d, user('ben'))).toHaveLength(0)
    expect(events.at(-1)).toMatchObject({ type: 'calendar.booking_page_created', principalId: 'ana' })
  })

  it('refuses bad windows, lengths and zones; only the owner edits; the agent on its own has none', async () => {
    const { d } = setup()
    await expect(createBookingPage(d, user('ana'), { ...mondays, windows: [] })).rejects.toThrow(/window/)
    await expect(createBookingPage(d, user('ana'), { ...mondays, windows: [{ weekday: 7, start: '10:00', end: '11:00' }] })).rejects.toThrow(/weekday/)
    await expect(createBookingPage(d, user('ana'), { ...mondays, windows: [{ weekday: 0, start: '11:00', end: '10:00' }] })).rejects.toThrow(/after/)
    await expect(createBookingPage(d, user('ana'), { ...mondays, durationMinutes: 5 })).rejects.toThrow(/durationMinutes/)
    await expect(createBookingPage(d, user('ana'), { ...mondays, timeZone: 'Berlin' })).rejects.toThrow(/time zone/)
    await expect(createBookingPage(d, agent, mondays)).rejects.toMatchObject({ code: 'forbidden' })
    const page = await createBookingPage(d, user('ana'), mondays)
    await expect(updateBookingPage(d, user('ben'), page.id, { title: 'Mine' })).rejects.toMatchObject({ code: 'not_found' })
    expect(await updateBookingPage(d, user('ana'), page.id, { durationMinutes: 60 })).toMatchObject({ durationMinutes: 60 })
  })
})

describe('the public booking page', () => {
  it('shows the windows’ slots minus the owner’s busy time', async () => {
    const { d, deps } = setup()
    await createBookingPage(d, user('ana'), mondays)
    await createEvent(deps, user('ana'), timed('2026-11-16', '10:30', '11:00'))
    const view = await publicBookingView(d, SLUG)
    expect(view).toMatchObject({ title: 'Intro call', hostName: 'Ana Lind', durationMinutes: 30, timeZone: 'Europe/Berlin' })
    expect(view.slots).toEqual(['2026-11-16T09:00:00.000Z', '2026-11-16T10:00:00.000Z', '2026-11-16T10:30:00.000Z'])
  })

  it('a guest books a free slot: an event with a video call on the owner’s calendar, the guest invited by the call', async () => {
    const { d, deps, booked, events } = setup()
    const page = await createBookingPage(d, user('ana'), mondays)
    const { booking } = await bookSlot(d, SLUG, { start: '2026-11-16T09:00:00.000Z', name: 'Mara Voss', email: 'Mara@Client.example' })
    expect(booking).toMatchObject({ guestName: 'Mara Voss', guestEmail: 'mara@client.example', start: '2026-11-16T09:00:00.000Z', end: '2026-11-16T09:30:00.000Z' })
    expect(booked).toEqual([expect.objectContaining({ userId: 'ana', guests: ['mara@client.example'], durationMinutes: 30, title: 'Intro call: Mara Voss' })])
    const event = await getEvent(deps, user('ana'), booking.eventId)
    expect(event).toMatchObject({ callId: 'call-1' })
    expect(events.at(-1)).toMatchObject({ type: 'calendar.booking_made', payload: { pageId: page.id } })
    // The slot is gone, for the next guest too.
    expect((await publicBookingView(d, SLUG)).slots).not.toContain('2026-11-16T09:00:00.000Z')
    await expect(bookSlot(d, SLUG, { start: '2026-11-16T09:00:00.000Z', name: 'Eve', email: 'eve@else.example' })).rejects.toThrow(/no longer free/)
    expect(await listBookings(d, user('ana'))).toHaveLength(1)
  })

  it('refuses a time that is no slot, a missing name or a bad address; an unknown or switched-off page does not exist', async () => {
    const { d } = setup()
    const page = await createBookingPage(d, user('ana'), mondays)
    await expect(bookSlot(d, SLUG, { start: '2026-11-16T09:10:00.000Z', name: 'Mara', email: 'mara@client.example' })).rejects.toThrow(/no longer free/)
    await expect(bookSlot(d, SLUG, { start: '2026-11-16T09:00:00.000Z', name: ' ', email: 'mara@client.example' })).rejects.toThrow(/name/)
    await expect(bookSlot(d, SLUG, { start: '2026-11-16T09:00:00.000Z', name: 'Mara', email: 'nope' })).rejects.toThrow(/email/)
    await expect(publicBookingView(d, 'unknown-slug-0123456789')).rejects.toMatchObject({ code: 'not_found' })
    await updateBookingPage(d, user('ana'), page.id, { active: false })
    await expect(publicBookingView(d, SLUG)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('when the call cannot be booked, nothing stays: no event, no booking, the slot free', async () => {
    const { d, store } = setup({ refuse: 'Calls: not set up' })
    await createBookingPage(d, user('ana'), mondays)
    await expect(bookSlot(d, SLUG, { start: '2026-11-16T09:00:00.000Z', name: 'Mara', email: 'mara@client.example' })).rejects.toThrow(/not set up/)
    expect(await listBookings(d, user('ana'))).toEqual([])
    expect(await store.inRange(['ana'], new Date('2026-11-16T00:00:00Z'), new Date('2026-11-17T00:00:00Z'))).toEqual([])
    expect((await publicBookingView(d, SLUG)).slots).toContain('2026-11-16T09:00:00.000Z')
  })
})
