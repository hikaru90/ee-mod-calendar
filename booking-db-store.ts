import type { BookingStore } from './booking-store'
import { asc, eq, inArray } from 'drizzle-orm'
import { calendarBookingPages, calendarBookings } from './schema'
import type { CalendarDb } from './db'

/** BookingStore over Postgres (migration 0212; in mod_calendar, on the module's own connection). */
export function dbBookingStore(db: CalendarDb): BookingStore {
  return {
    async insertPage(row) {
      await db.insert(calendarBookingPages).values(row)
    },
    async updatePage(id, patch) {
      const out = await db.update(calendarBookingPages).set(patch).where(eq(calendarBookingPages.id, id)).returning({ id: calendarBookingPages.id })
      if (out.length === 0) throw new Error(`booking page ${id} not found`)
    },
    async getPage(id) {
      const [r] = await db.select().from(calendarBookingPages).where(eq(calendarBookingPages.id, id)).limit(1)
      return r ?? null
    },
    async pageBySlug(slug) {
      const [r] = await db.select().from(calendarBookingPages).where(eq(calendarBookingPages.slug, slug)).limit(1)
      return r ?? null
    },
    async pagesOf(ownerId) {
      return db.select().from(calendarBookingPages).where(eq(calendarBookingPages.ownerId, ownerId)).orderBy(asc(calendarBookingPages.createdAt))
    },
    async insertBooking(row) {
      const out = await db
        .insert(calendarBookings)
        .values(row)
        .onConflictDoNothing({ target: [calendarBookings.pageId, calendarBookings.startsAt] })
        .returning({ id: calendarBookings.id })
      return out.length > 0
    },
    async setBookingEvent(id, eventId) {
      const out = await db.update(calendarBookings).set({ eventId }).where(eq(calendarBookings.id, id)).returning({ id: calendarBookings.id })
      if (out.length === 0) throw new Error(`booking ${id} not found`)
    },
    async deleteBooking(id) {
      await db.delete(calendarBookings).where(eq(calendarBookings.id, id))
    },
    async bookingsOf(pageIds) {
      if (pageIds.length === 0) return []
      return db
        .select()
        .from(calendarBookings)
        .where(inArray(calendarBookings.pageId, [...pageIds]))
        .orderBy(asc(calendarBookings.startsAt))
    },
  }
}

/** The booking pages that are switched on (port `calendar.booking-pages`: the core's security check lists them). */
export async function activeBookingPages(db: CalendarDb): Promise<Array<{ id: string; title: string; slug: string }>> {
  return db
    .select({ id: calendarBookingPages.id, title: calendarBookingPages.title, slug: calendarBookingPages.slug })
    .from(calendarBookingPages)
    .where(eq(calendarBookingPages.active, true))
}
