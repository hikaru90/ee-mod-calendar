import type { BookingPageRow, BookingRow, BookingStore, BookingWindow } from './booking-store'
import { randomBytes, randomUUID } from 'node:crypto'
import { CalendarError, label, type CalendarErrorParam } from './errors'
import type { CalendarErrorKey } from './error-messages'
import { createEventWithCall } from './event-calls'
import { freeBusy, membersById, personOf, viewerOf, type Actor, type CalendarDeps } from './service'
import { addDays, isTimeZone, localOf, parseWall, wallToInstant, weekdayOf } from './time'
import { CALENDAR_LIMITS } from './types'

/**
 * Booking pages (Contribute 70ec4809), like Google's or Teams' booking pages: a member sets
 * bookable windows per weekday and a slot length; the public link /book/<slug> (no sign-in; the
 * unguessable slug is the proof) shows the free slots — the windows minus the member's busy time,
 * read the same way colleagues see it (calendar.free_busy) — and a guest picks one with their name
 * and email. That makes an event on the member's calendar with a video call (Calls' schedule,
 * through the calls.scheduler port), and Calls mails the guest the confirmation with the join
 * link (the email module's company sending). One slot is booked once (the store's claim).
 */

export const BOOKING_LIMITS = {
  windows: 28,
  minDuration: 10,
  maxDuration: 240,
  maxHorizonDays: 60,
  maxNoticeMinutes: 7 * 24 * 60,
  pagesPerMember: 20,
} as const

export const BOOKING_DEFAULTS = { horizonDays: 14, noticeMinutes: 120 } as const

export type BookingDeps = {
  calendar: CalendarDeps
  bookings: BookingStore
  /** The public link's slug (tests pin it). */
  newSlug?: () => string
}

export type BookingPageDto = {
  id: string
  title: string
  durationMinutes: number
  windows: BookingWindow[]
  timeZone: string
  horizonDays: number
  noticeMinutes: number
  active: boolean
  /** The public link's path (the origin goes in front). */
  path: string
}

export type BookingDto = { id: string; pageId: string; eventId: string | null; guestName: string; guestEmail: string; start: string; end: string }

export type PublicBookingView = { title: string; hostName: string; durationMinutes: number; timeZone: string; slots: string[] }

const invalid = (key: CalendarErrorKey, params?: Record<string, CalendarErrorParam>) => new CalendarError('invalid', key, params)
const notFound = () => new CalendarError('not_found', 'calendar_err_booking_page_missing')
const now = (d: CalendarDeps) => (d.now ? d.now() : new Date())
const newId = (d: CalendarDeps) => (d.newId ? d.newId() : randomUUID())
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const SLUG = /^[A-Za-z0-9_-]{16,64}$/

export const bookingPath = (slug: string) => `/book/${slug}`

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

function intIn(value: unknown, label: CalendarErrorParam, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw invalid('calendar_err_whole_number', { label, min, max, got: JSON.stringify(value ?? null) })
  }
  return value
}

function parseTitle(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw invalid('calendar_err_booking_title')
  if (value.trim().length > CALENDAR_LIMITS.title) throw invalid('calendar_err_title_too_long', { max: CALENDAR_LIMITS.title })
  return value.trim()
}

function parseWindows(value: unknown): BookingWindow[] {
  if (!Array.isArray(value) || value.length === 0) throw invalid('calendar_err_booking_windows')
  if (value.length > BOOKING_LIMITS.windows) throw invalid('calendar_err_booking_windows_max', { max: BOOKING_LIMITS.windows })
  return value.map((raw: unknown) => {
    const w = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const weekday = intIn(w.weekday, label('calendar_label_window_weekday'), 0, 6)
    if (typeof w.start !== 'string' || !HHMM.test(w.start) || typeof w.end !== 'string' || !HHMM.test(w.end)) {
      throw invalid('calendar_err_window_times')
    }
    if (minutes(w.end) <= minutes(w.start)) throw invalid('calendar_err_window_order')
    return { weekday, start: w.start, end: w.end }
  })
}

function parseZone(value: unknown): string {
  if (!isTimeZone(value)) throw invalid('calendar_err_booking_zone', { got: JSON.stringify(value ?? null) })
  return value
}

function dto(r: BookingPageRow): BookingPageDto {
  return {
    id: r.id,
    title: r.title,
    durationMinutes: r.durationMinutes,
    windows: r.windows.map((w) => ({ ...w })),
    timeZone: r.timeZone,
    horizonDays: r.horizonDays,
    noticeMinutes: r.noticeMinutes,
    active: r.active,
    path: bookingPath(r.slug),
  }
}

const bookingDto = (b: BookingRow): BookingDto => ({
  id: b.id,
  pageId: b.pageId,
  eventId: b.eventId,
  guestName: b.guestName,
  guestEmail: b.guestEmail,
  start: b.startsAt.toISOString(),
  end: b.endsAt.toISOString(),
})

export type BookingPageInput = {
  title?: unknown
  durationMinutes?: unknown
  windows?: unknown
  timeZone?: unknown
  horizonDays?: unknown
  noticeMinutes?: unknown
  active?: unknown
}

export async function createBookingPage(d: BookingDeps, actor: Actor, input: BookingPageInput): Promise<BookingPageDto> {
  const v = await viewerOf(d.calendar, actor)
  const owner = personOf(v)
  if ((await d.bookings.pagesOf(owner)).length >= BOOKING_LIMITS.pagesPerMember) throw invalid('calendar_err_booking_pages_max', { max: BOOKING_LIMITS.pagesPerMember })
  const at = now(d.calendar)
  const row: BookingPageRow = {
    id: newId(d.calendar),
    ownerId: owner,
    slug: d.newSlug ? d.newSlug() : randomBytes(18).toString('base64url'),
    title: parseTitle(input.title),
    durationMinutes: intIn(input.durationMinutes, 'durationMinutes', BOOKING_LIMITS.minDuration, BOOKING_LIMITS.maxDuration),
    windows: parseWindows(input.windows),
    timeZone: parseZone(input.timeZone),
    horizonDays: input.horizonDays === undefined ? BOOKING_DEFAULTS.horizonDays : intIn(input.horizonDays, 'horizonDays', 1, BOOKING_LIMITS.maxHorizonDays),
    noticeMinutes:
      input.noticeMinutes === undefined ? BOOKING_DEFAULTS.noticeMinutes : intIn(input.noticeMinutes, 'noticeMinutes', 0, BOOKING_LIMITS.maxNoticeMinutes),
    active: true,
    createdAt: at,
    updatedAt: at,
  }
  await d.bookings.insertPage(row)
  await d.calendar.audit({ type: 'calendar.booking_page_created', principalId: v.principalId, payload: { id: row.id } })
  return dto(row)
}

async function ownPage(d: BookingDeps, actor: Actor, rawId: unknown): Promise<{ row: BookingPageRow; principalId: string }> {
  const v = await viewerOf(d.calendar, actor)
  const owner = personOf(v)
  const row = typeof rawId === 'string' ? await d.bookings.getPage(rawId) : null
  if (!row || row.ownerId !== owner) throw new CalendarError('not_found', 'calendar_err_booking_page_not_found')
  return { row, principalId: v.principalId }
}

export async function updateBookingPage(d: BookingDeps, actor: Actor, rawId: unknown, input: BookingPageInput): Promise<BookingPageDto> {
  const { row, principalId } = await ownPage(d, actor, rawId)
  const patch: Partial<BookingPageRow> = {}
  if (input.title !== undefined) patch.title = parseTitle(input.title)
  if (input.durationMinutes !== undefined) patch.durationMinutes = intIn(input.durationMinutes, 'durationMinutes', BOOKING_LIMITS.minDuration, BOOKING_LIMITS.maxDuration)
  if (input.windows !== undefined) patch.windows = parseWindows(input.windows)
  if (input.timeZone !== undefined) patch.timeZone = parseZone(input.timeZone)
  if (input.horizonDays !== undefined) patch.horizonDays = intIn(input.horizonDays, 'horizonDays', 1, BOOKING_LIMITS.maxHorizonDays)
  if (input.noticeMinutes !== undefined) patch.noticeMinutes = intIn(input.noticeMinutes, 'noticeMinutes', 0, BOOKING_LIMITS.maxNoticeMinutes)
  if (input.active !== undefined) {
    if (typeof input.active !== 'boolean') throw invalid('calendar_err_active_bool')
    patch.active = input.active
  }
  const fields = Object.keys(patch)
  if (fields.length === 0) throw invalid('calendar_err_nothing_to_change')
  const at = now(d.calendar)
  await d.bookings.updatePage(row.id, { ...patch, updatedAt: at })
  await d.calendar.audit({ type: 'calendar.booking_page_updated', principalId, payload: { id: row.id, fields } })
  return dto({ ...row, ...patch, updatedAt: at })
}

export async function listBookingPages(d: BookingDeps, actor: Actor): Promise<BookingPageDto[]> {
  const owner = personOf(await viewerOf(d.calendar, actor))
  return (await d.bookings.pagesOf(owner)).map(dto)
}

/** The bookings made on the person's pages (one page with pageId), soonest first. */
export async function listBookings(d: BookingDeps, actor: Actor, input: { pageId?: unknown } = {}): Promise<BookingDto[]> {
  if (input.pageId !== undefined) {
    const { row } = await ownPage(d, actor, input.pageId)
    return (await d.bookings.bookingsOf([row.id])).map(bookingDto)
  }
  const owner = personOf(await viewerOf(d.calendar, actor))
  const pages = await d.bookings.pagesOf(owner)
  return (await d.bookings.bookingsOf(pages.map((p) => p.id))).map(bookingDto)
}

// ── the public side ───────────────────────────────────────────────────────────

async function publicPage(d: BookingDeps, slug: unknown): Promise<BookingPageRow> {
  if (typeof slug !== 'string' || !SLUG.test(slug)) throw notFound()
  const row = await d.bookings.pageBySlug(slug)
  if (!row || !row.active) throw notFound()
  // A page of someone who left the company books nothing.
  if (!(await d.calendar.roleOf(row.ownerId))) throw notFound()
  return row
}

/** The free slots of a page from now on: its windows, minus the owner's busy time and what is already booked. */
async function freeSlots(d: BookingDeps, page: BookingPageRow): Promise<Date[]> {
  const at = now(d.calendar)
  const earliest = at.getTime() + page.noticeMinutes * 60_000
  const today = localOf(at, page.timeZone).day
  const candidates: Date[] = []
  for (let i = 0; i <= page.horizonDays; i++) {
    const day = addDays(today, i)
    const weekday = weekdayOf(day)
    for (const w of page.windows.filter((x) => x.weekday === weekday)) {
      for (let m = minutes(w.start); m + page.durationMinutes <= minutes(w.end); m += page.durationMinutes) {
        const start = wallToInstant(parseWall(`${day}T${hhmm(m)}`)!, page.timeZone)
        if (start.getTime() >= earliest) candidates.push(start)
      }
    }
  }
  if (candidates.length === 0) return []
  const span = page.durationMinutes * 60_000
  const from = new Date(Math.min(...candidates.map((c) => c.getTime())))
  const to = new Date(Math.max(...candidates.map((c) => c.getTime())) + span)
  const [busy] = await freeBusy(d.calendar, { kind: 'user', userId: page.ownerId }, { memberIds: [page.ownerId], from: from.toISOString(), to: to.toISOString() })
  const blocks = (busy?.blocks ?? []).map((b) => [Date.parse(b.start), Date.parse(b.end)] as const)
  const booked = (await d.bookings.bookingsOf([page.id])).map((b) => [b.startsAt.getTime(), b.endsAt.getTime()] as const)
  const taken = [...blocks, ...booked]
  return [...new Map(candidates.map((c) => [c.getTime(), c])).values()]
    .filter((c) => !taken.some(([s, e]) => c.getTime() < e && c.getTime() + span > s))
    .sort((a, b) => a.getTime() - b.getTime())
}

/** What the public page shows: the title, whose page it is, the slot length and the free slots. */
export async function publicBookingView(d: BookingDeps, slug: unknown): Promise<PublicBookingView> {
  const page = await publicPage(d, slug)
  const [members, privacy] = await Promise.all([membersById(d.calendar), d.calendar.privacy(null)])
  const host = members.get(page.ownerId)
  return {
    title: page.title,
    // A public page has no viewer: with privacy mode on, a hidden host reads "Hidden person".
    hostName: host === undefined ? 'Your host' : privacy.on ? privacy.displayName(host) : host.name,
    durationMinutes: page.durationMinutes,
    timeZone: page.timeZone,
    slots: (await freeSlots(d, page)).map((s) => s.toISOString()),
  }
}

/**
 * A guest books a slot: it must be one of the free slots right now. The slot is claimed first (one
 * booking per start), then the event with its call is made on the owner's calendar (the call
 * booking mails the guest the join link); when that fails, the claim is let go and nothing stays.
 */
export async function bookSlot(
  d: BookingDeps,
  slug: unknown,
  input: { start?: unknown; name?: unknown; email?: unknown },
): Promise<{ booking: BookingDto }> {
  const page = await publicPage(d, slug)
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (name === '' || name.length > CALENDAR_LIMITS.attendeeName) throw invalid('calendar_err_give_name')
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
  if (!EMAIL.test(email) || email.length > CALENDAR_LIMITS.email) throw invalid('calendar_err_give_email')
  const start = typeof input.start === 'string' ? new Date(input.start) : null
  if (!start || Number.isNaN(start.getTime())) throw invalid('calendar_err_pick_time')
  if (!(await freeSlots(d, page)).some((s) => s.getTime() === start.getTime())) {
    throw invalid('calendar_err_time_taken')
  }
  const end = new Date(start.getTime() + page.durationMinutes * 60_000)
  const row: BookingRow = {
    id: newId(d.calendar),
    pageId: page.id,
    eventId: null,
    guestName: name,
    guestEmail: email,
    startsAt: start,
    endsAt: end,
    createdAt: now(d.calendar),
  }
  if (!(await d.bookings.insertBooking(row))) throw invalid('calendar_err_time_taken')
  try {
    const wall = (at: Date) => {
      const l = localOf(at, page.timeZone)
      return `${l.day}T${l.time}`
    }
    const event = await createEventWithCall(
      d.calendar,
      { kind: 'user', userId: page.ownerId },
      {
        title: `${page.title}: ${name}`.slice(0, CALENDAR_LIMITS.title),
        allDay: false,
        start: wall(start),
        end: wall(end),
        timeZone: page.timeZone,
        attendees: [{ email, name }],
      },
      {},
    )
    await d.bookings.setBookingEvent(row.id, event.id)
    await d.calendar.audit({ type: 'calendar.booking_made', principalId: page.ownerId, payload: { id: row.id, pageId: page.id, eventId: event.id } })
    return { booking: bookingDto({ ...row, eventId: event.id }) }
  } catch (err) {
    await d.bookings.deleteBooking(row.id)
    throw err
  }
}
