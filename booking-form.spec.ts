import { describe, expect, it } from 'vitest'
import { bookingFormInput, weekdayRows } from './booking-form'

describe('booking-page form', () => {
  it('reads the weekdays switched on with their times, and the numbers', () => {
    const f = new FormData()
    f.set('title', 'Intro')
    f.set('durationMinutes', '30')
    f.set('timeZone', 'Europe/Berlin')
    f.set('horizonDays', '')
    f.set('w0on', 'on')
    f.set('w0start', '09:00')
    f.set('w0end', '12:00')
    f.set('w2start', '10:00')
    f.set('w2end', '11:00')
    expect(bookingFormInput(f)).toEqual({
      title: 'Intro',
      durationMinutes: 30,
      windows: [{ weekday: 0, start: '09:00', end: '12:00' }],
      timeZone: 'Europe/Berlin',
      horizonDays: undefined,
      noticeMinutes: undefined,
    })
  })

  it('rows: a new page is Mon–Fri 9–17; a page shows its own windows', () => {
    expect(weekdayRows(null).map((r) => r.on)).toEqual([true, true, true, true, true, false, false])
    const rows = weekdayRows([{ weekday: 6, start: '10:00', end: '12:00' }])
    expect(rows[6]).toEqual({ on: true, start: '10:00', end: '12:00' })
    expect(rows[0]!.on).toBe(false)
  })
})
