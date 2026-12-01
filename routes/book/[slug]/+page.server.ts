import type { BookingDeps } from '../../../booking'
import { fail } from '@sveltejs/kit'
import type { Actions, PageServerLoad } from '$lib/module-kit/types'
import { refusalReport } from '$lib/server/errors/report'
import { createMemoryRateLimiter } from '$lib/server/mail/api-send'
import { CalendarError, ERROR_STATUS } from '../../../errors'
import { calendarErrorReport } from '../../../http'

/**
 * /book/<slug> — a member's public booking page (Contribute 70ec4809). Public, outside the shell:
 * no account; the unguessable slug is the proof. Per-visitor rate limits keep it from being
 * scraped or used to spam the member's calendar and the guests' inboxes (the same in-memory
 * fixed window as the public list sign-up page).
 */
export const _deps = {
  booking: async (): Promise<BookingDeps> => (await import('../../../live')).bookingDeps(),
  views: createMemoryRateLimiter({ limit: 60, windowMs: 10 * 60_000 }),
  books: createMemoryRateLimiter({ limit: 5, windowMs: 60 * 60_000 }),
}

export const load = (async ({ params, setHeaders, getClientAddress }) => {
  const { publicBookingView } = await import('../../../booking')
  setHeaders({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
  if (!_deps.views.take(getClientAddress()).ok) return { slug: params.slug, view: null, limited: true }
  try {
    return { slug: params.slug, view: await publicBookingView(await _deps.booking(), params.slug), limited: false }
  } catch (err) {
    if (err instanceof CalendarError && err.code === 'not_found') return { slug: params.slug, view: null, limited: false }
    throw err
  }
}) satisfies PageServerLoad

export const actions = {
  book: async ({ params, request, getClientAddress }) => {
    const { bookSlot } = await import('../../../booking')
    const attempted = 'Booking a time on a public booking page'
    if (!_deps.books.take(getClientAddress()).ok) {
      return fail(
        429,
        refusalReport('Too many bookings from here. Try again in an hour.', {
          attempted,
          nextSteps: ['The per-visitor rate limit (5 bookings an hour, modules/calendar/routes/book/[slug]/+page.server.ts) refused this; it resets by itself.'],
        }),
      )
    }
    const form = await request.formData()
    try {
      const { booking } = await bookSlot(await _deps.booking(), params.slug, {
        start: form.get('start') ?? undefined,
        name: form.get('name') ?? undefined,
        email: form.get('email') ?? undefined,
      })
      return { booked: { start: booking.start, end: booking.end, email: booking.guestEmail } }
    } catch (err) {
      if (err instanceof CalendarError) return fail(ERROR_STATUS[err.code], calendarErrorReport(err, attempted))
      throw err
    }
  },
} satisfies Actions
