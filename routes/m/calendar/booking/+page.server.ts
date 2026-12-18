import type { BookingDeps } from '../../../../booking'
import type { Actions, PageServerLoad } from 'eigen-sdk/official/ui/types'
import { createBookingPage, listBookingPages, listBookings, updateBookingPage } from '../../../../booking'
import { bookingFormInput } from '../../../../booking-form'
import { calendarAction, calendarLoad, personActor } from '../../../../http'

/**
 * /m/calendar/booking (Contribute 70ec4809): the person's booking pages — make one, change its
 * windows and slot length, switch it off and on, copy its public link, see the upcoming bookings.
 * The same service calls as calendar.create_booking_page / calendar.update_booking_page.
 */
export const _deps = {
  booking: async (): Promise<BookingDeps> => (await import('../../../../live')).bookingDeps(),
  timeZoneFor: async (userId: string) => (await import('../../../../live')).timeZoneFor(userId),
  now: () => new Date(),
}

export const load = (async ({ locals, url, request }) => {
  const actor = personActor(locals.user)
  return calendarLoad({ request, locals }, 'Opening the booking pages', async () => {
    const d = await _deps.booking()
    const now = _deps.now().getTime()
    return {
      pages: await listBookingPages(d, actor),
      bookings: (await listBookings(d, actor)).filter((b) => Date.parse(b.end) > now),
      origin: url.origin,
      timeZone: await _deps.timeZoneFor(actor.userId),
    }
  })
}) satisfies PageServerLoad

export const actions = {
  createBookingPage: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 'createBookingPage', 'Making a booking page', async () => ({
      page: await createBookingPage(await _deps.booking(), actor, bookingFormInput(form)),
    }))
  },
  updateBookingPage: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 'updateBookingPage', 'Changing a booking page', async () => ({
      page: await updateBookingPage(await _deps.booking(), actor, form.get('id'), bookingFormInput(form)),
    }))
  },
  setBookingActive: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 'setBookingActive', 'Switching a booking page on or off', async () => ({
      page: await updateBookingPage(await _deps.booking(), actor, form.get('id'), { active: form.get('active') === 'true' }),
    }))
  },
} satisfies Actions
