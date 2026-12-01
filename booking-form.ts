import type { BookingPageInput } from './booking'
import type { BookingWindow } from './booking-store'

/**
 * The booking-page form of /m/calendar/booking: one row per weekday (on/off, from, to) plus title,
 * slot length, zone, how far ahead and the notice. Parsing only: the service validates.
 */

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const

const num = (v: FormDataEntryValue | null) => (v === null || v === '' ? undefined : Number(v))

export function bookingFormInput(form: FormData): BookingPageInput {
  const windows: BookingWindow[] = []
  WEEKDAYS.forEach((_, weekday) => {
    if (form.get(`w${weekday}on`) !== 'on') return
    windows.push({ weekday, start: String(form.get(`w${weekday}start`) ?? ''), end: String(form.get(`w${weekday}end`) ?? '') })
  })
  return {
    title: form.get('title') ?? undefined,
    durationMinutes: num(form.get('durationMinutes')),
    windows,
    timeZone: form.get('timeZone') ?? undefined,
    horizonDays: num(form.get('horizonDays')),
    noticeMinutes: num(form.get('noticeMinutes')),
  }
}

/** The weekday rows a form shows for a page (one window per weekday; a new page: Mon–Fri 9–17). */
export function weekdayRows(windows: BookingWindow[] | null): Array<{ on: boolean; start: string; end: string }> {
  return WEEKDAYS.map((_, weekday) => {
    if (windows === null) return { on: weekday < 5, start: '09:00', end: '17:00' }
    const w = windows.find((x) => x.weekday === weekday)
    return w ? { on: true, start: w.start, end: w.end } : { on: false, start: '09:00', end: '17:00' }
  })
}
