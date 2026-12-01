/**
 * Booking pages (Contribute 70ec4809): a member's bookable windows and slot length behind a public
 * link, and the bookings guests made on it. Company-level tables (migration 0210), like
 * calendar_events: who sees what is decided in booking.ts.
 */

/** One bookable window of a weekday (Monday = 0 … Sunday = 6), wall times in the page's zone. */
export type BookingWindow = { weekday: number; start: string; end: string }

export type BookingPageRow = {
  id: string
  ownerId: string
  /** The unguessable part of the public link (/book/<slug>). */
  slug: string
  title: string
  durationMinutes: number
  windows: BookingWindow[]
  timeZone: string
  /** How many days ahead guests can book. */
  horizonDays: number
  /** How long before a slot booking closes. */
  noticeMinutes: number
  active: boolean
  createdAt: Date
  updatedAt: Date
}

export type BookingRow = {
  id: string
  pageId: string
  /** The event on the owner's calendar (null only while it is being made). */
  eventId: string | null
  guestName: string
  guestEmail: string
  startsAt: Date
  endsAt: Date
  createdAt: Date
}

export type BookingPagePatch = Partial<Pick<BookingPageRow, 'title' | 'durationMinutes' | 'windows' | 'timeZone' | 'horizonDays' | 'noticeMinutes' | 'active' | 'updatedAt'>>

export type BookingStore = {
  insertPage(row: BookingPageRow): Promise<void>
  updatePage(id: string, patch: BookingPagePatch): Promise<void>
  getPage(id: string): Promise<BookingPageRow | null>
  pageBySlug(slug: string): Promise<BookingPageRow | null>
  pagesOf(ownerId: string): Promise<BookingPageRow[]>
  /** Claims the slot: false when the page already has a booking at this start. */
  insertBooking(row: BookingRow): Promise<boolean>
  setBookingEvent(id: string, eventId: string): Promise<void>
  deleteBooking(id: string): Promise<void>
  /** The bookings of these pages, soonest first. */
  bookingsOf(pageIds: readonly string[]): Promise<BookingRow[]>
}

export function memoryBookingStore(): BookingStore {
  const pages = new Map<string, BookingPageRow>()
  const bookings = new Map<string, BookingRow>()
  const copyPage = (r: BookingPageRow): BookingPageRow => ({ ...r, windows: r.windows.map((w) => ({ ...w })) })
  return {
    async insertPage(row) {
      pages.set(row.id, copyPage(row))
    },
    async updatePage(id, patch) {
      const r = pages.get(id)
      if (!r) throw new Error(`booking page ${id} not found`)
      pages.set(id, copyPage({ ...r, ...patch }))
    },
    async getPage(id) {
      const r = pages.get(id)
      return r ? copyPage(r) : null
    },
    async pageBySlug(slug) {
      const r = [...pages.values()].find((p) => p.slug === slug)
      return r ? copyPage(r) : null
    },
    async pagesOf(ownerId) {
      return [...pages.values()].filter((p) => p.ownerId === ownerId).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map(copyPage)
    },
    async insertBooking(row) {
      if ([...bookings.values()].some((b) => b.pageId === row.pageId && b.startsAt.getTime() === row.startsAt.getTime())) return false
      bookings.set(row.id, { ...row })
      return true
    },
    async setBookingEvent(id, eventId) {
      const r = bookings.get(id)
      if (!r) throw new Error(`booking ${id} not found`)
      bookings.set(id, { ...r, eventId })
    },
    async deleteBooking(id) {
      bookings.delete(id)
    },
    async bookingsOf(pageIds) {
      return [...bookings.values()].filter((b) => pageIds.includes(b.pageId)).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()).map((b) => ({ ...b }))
    },
  }
}
