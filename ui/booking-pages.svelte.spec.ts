import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import BookingPages from './booking-pages.svelte'

const intro = {
  id: 'p1',
  title: 'Intro call',
  durationMinutes: 30,
  windows: [{ weekday: 0, start: '10:00', end: '12:00' }],
  timeZone: 'Europe/Berlin',
  horizonDays: 14,
  noticeMinutes: 120,
  active: true,
  path: '/book/slug-of-ana-0123456789',
}
const booking = { id: 'b1', pageId: 'p1', eventId: 'e1', guestName: 'Mara Voss', guestEmail: 'mara@client.example', start: '2026-11-16T09:00:00.000Z', end: '2026-11-16T09:30:00.000Z' }
const base = { origin: 'https://os.example.com', timeZone: 'Europe/Berlin' }

describe('booking-pages.svelte', () => {
  it('lists a page with its link, windows and upcoming bookings; the switch posts active=false', async () => {
    render(BookingPages, { ...base, pages: [intro], bookings: [booking] })
    await expect.element(page.getByRole('heading', { name: 'Intro call' })).toBeVisible()
    await expect.element(page.getByTestId('booking-link')).toHaveTextContent('https://os.example.com/book/slug-of-ana-0123456789')
    await expect.element(page.getByText(/30 min · Mon 10:00–12:00/)).toBeVisible()
    await expect.element(page.getByTestId('booking-row')).toHaveTextContent(/Mara Voss/)
    const toggle = document.querySelector<HTMLFormElement>('form[action="?/setBookingActive"]')!
    expect(new FormData(toggle).get('active')).toBe('false')
  })

  it('New booking page opens the form: Mon–Fri on by default, in the person’s zone; Edit fills the page’s own', async () => {
    render(BookingPages, { ...base, pages: [intro], bookings: [] })
    await page.getByTestId('booking-new').click()
    const form = document.querySelector<HTMLFormElement>('form[action="?/createBookingPage"]')!
    const data = new FormData(form)
    expect(data.get('w0on')).toBe('on')
    expect(data.get('w5on')).toBeNull()
    expect(data.get('timeZone')).toBe('Europe/Berlin')
    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'Edit' }).click()
    const edit = new FormData(document.querySelector<HTMLFormElement>('form[action="?/updateBookingPage"]')!)
    expect(edit.get('id')).toBe('p1')
    expect(edit.get('w0on')).toBe('on')
    expect(edit.get('w1on')).toBeNull()
    expect(edit.get('w0end')).toBe('12:00')
  })

  it('no pages yet; a switched-off page says Off; a refusal shows', async () => {
    const { unmount } = render(BookingPages, { ...base, pages: [], bookings: [], error: { error: 'A window ends after it starts.', agent: null } })
    await expect.element(page.getByText('No booking pages yet.')).toBeVisible()
    await expect.element(page.getByRole('alert')).toHaveTextContent(/ends after/)
    unmount()
    render(BookingPages, { ...base, pages: [{ ...intro, active: false }], bookings: [] })
    await expect.element(page.getByText('Off', { exact: true })).toBeVisible()
    await expect.element(page.getByRole('button', { name: 'Switch on' })).toBeVisible()
  })
})
