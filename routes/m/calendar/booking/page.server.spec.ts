import { describe, expect, it } from 'vitest'
import { bindTestPageHost } from 'eigen-sdk/official/test-kernel'
import { memoryBookingStore } from '../../../../booking-store'
import { fixture } from '../../../../test-fixtures'
import { _deps, actions, load } from './+page.server'

// The page's error shape comes from the SDK's page host (the core's in the app).
bindTestPageHost()

/** /m/calendar/booking: the person's pages; the forms make, change and switch them (calendar.*_booking_page). */

function setup() {
  const f = fixture()
  const d = { calendar: f.deps, bookings: memoryBookingStore(), newSlug: () => 'slug-of-ana-0123456789' }
  _deps.booking = async () => d
  _deps.timeZoneFor = async () => 'Europe/Berlin'
  return d
}

const post = (name: keyof typeof actions, fields: Record<string, string>) => {
  const body = new FormData()
  for (const [k, v] of Object.entries(fields)) body.set(k, v)
  return actions[name]({ locals: { user: { id: 'ana' } }, request: new Request('http://x', { method: 'POST', body }) } as never) as Promise<Record<string, unknown>>
}
const show = async () =>
  (await load({ locals: { user: { id: 'ana' } }, url: new URL('https://os.example.com/m/calendar/booking') } as never)) as {
    pages: Array<{ id: string; active: boolean; durationMinutes: number }>
    origin: string
  }

describe('/m/calendar/booking', () => {
  it('create, edit, switch off — and a refusal comes back with the action', async () => {
    setup()
    const fields = { title: 'Intro', durationMinutes: '30', timeZone: 'Europe/Berlin', w0on: 'on', w0start: '09:00', w0end: '12:00' }
    await post('createBookingPage', fields)
    const { pages, origin } = await show()
    expect(origin).toBe('https://os.example.com')
    expect(pages).toHaveLength(1)
    const id = pages[0]!.id
    await post('updateBookingPage', { ...fields, id, durationMinutes: '45' })
    await post('setBookingActive', { id, active: 'false' })
    expect((await show()).pages[0]).toMatchObject({ durationMinutes: 45, active: false })
    expect(await post('createBookingPage', { ...fields, w0on: '' })).toMatchObject({ status: 400, data: { action: 'createBookingPage' } })
  })
})
