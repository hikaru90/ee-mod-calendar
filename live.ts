import type { BookingDeps } from './booking'
import type { CalendarDeps } from './service'
import { auditOf, authOf, directoryOf, privacyOf, timeOf } from 'eigen-sdk/official'
import { calendarContext } from './context'
import { calendarDb } from './db'
import { dbCalendarStore } from './db-store'

/**
 * Live wiring, all through the SDK context the core's module host injects (plan/phase-module-repos.md
 * R1, R3): the DB store on the module's own connection (ctx.data.db(), schema mod_calendar; no RLS,
 * the service decides who sees what), company roles from core auth, members from the directory,
 * kernel events with the person who caused them, Calls for a call on an event (its port
 * `calls.scheduler`), the core's interaction ledger for meetings (meetings-live.ts). Imported lazily,
 * so loading the module touches no database.
 */

let depsPromise: Promise<CalendarDeps> | null = null

export function calendarDeps(): Promise<CalendarDeps> {
  depsPromise ??= (async (): Promise<CalendarDeps> => {
    const ctx = calendarContext()
    const { liveCalendarCalls } = await import('./calls-live')
    const { syncHook } = await import('./sync/live')
    const { liveMeetingReporter } = await import('./meetings-live')
    const { meetingsHook, reportingCalendarStore } = await import('./meetings')
    const audit = auditOf(ctx)
    const meetings = liveMeetingReporter()
    return {
      // Every change of an event is reported to the core's interaction ledger (meetings.ts).
      store: reportingCalendarStore(dbCalendarStore(calendarDb(ctx)), meetings),
      members: () => directoryOf(ctx).members(),
      roleOf: (userId) => authOf(ctx).roleOf(userId),
      // Privacy mode: how people read to the viewer (names on events, pickers, availability).
      privacy: (viewerId) => privacyOf(ctx).forViewer(viewerId),
      audit: ({ type, principalId, payload }) => audit.emit({ type, principalId, payload }),
      calls: liveCalendarCalls(),
      // A member's changes go to their connected Google / Microsoft calendar (K5/K6).
      sync: await syncHook(),
      meetings: meetingsHook(meetings),
    }
  })().catch((err) => {
    depsPromise = null
    throw err
  })
  return depsPromise
}

/** The person's own time zone (their preferred one, else the company's anchor zone, as Memory's agenda uses it). */
export async function timeZoneFor(userId: string): Promise<string> {
  return timeOf(calendarContext()).zoneOf(userId)
}

let bookingPromise: Promise<BookingDeps> | null = null

/** Booking pages (Contribute 70ec4809): the calendar deps and the booking tables on the module's connection. */
export function bookingDeps(): Promise<BookingDeps> {
  bookingPromise ??= (async () => {
    const { dbBookingStore } = await import('./booking-db-store')
    return { calendar: await calendarDeps(), bookings: dbBookingStore(calendarDb(calendarContext())) }
  })().catch((err) => {
    bookingPromise = null
    throw err
  })
  return bookingPromise
}

/** The port `calendar.booking-pages`: the public booking pages that are switched on (the security check). */
export async function activeBookingPages(): Promise<Array<{ id: string; title: string; slug: string }>> {
  const { activeBookingPages: active } = await import('./booking-db-store')
  return active(calendarDb(calendarContext()))
}
