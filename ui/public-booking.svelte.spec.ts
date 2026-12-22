import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import PublicBooking from './public-booking.svelte'

const view = {
  title: 'Intro call',
  hostName: 'Ana Lind',
  durationMinutes: 30,
  timeZone: 'Europe/Berlin',
  slots: ['2026-11-16T09:00:00.000Z', '2026-11-16T09:30:00.000Z', '2026-11-17T09:00:00.000Z'],
}

describe('public-booking.svelte (/book/<slug>)', () => {
  it('shows the slots by day; picking one with name and email posts ?/book', async () => {
    render(PublicBooking, { view })
    await expect.element(page.getByRole('heading', { name: 'Intro call' })).toBeVisible()
    await expect.element(page.getByText(/With Ana Lind · 30 minutes/)).toBeVisible()
    expect(page.getByRole('radio').elements()).toHaveLength(3)
    const start = document.querySelector<HTMLInputElement>('input[name="start"]')!
    expect(start.checkValidity()).toBe(false) // no slot picked: the browser refuses to send
    await page.getByText('10:30').click()
    await page.getByLabelText('Your name').fill('Mara')
    await page.getByLabelText('Your email').fill('mara@client.example')
    expect(start.checkValidity()).toBe(true)
    const form = document.querySelector<HTMLFormElement>('form')!
    expect(form.getAttribute('action')).toBe('?/book')
    const data = new FormData(form)
    expect(data.get('start')).toBe('2026-11-16T09:30:00.000Z')
    expect(data.get('email')).toBe('mara@client.example')
  })

  it('booked: the confirmation; a refusal shows; no page; no free times', async () => {
    const a = render(PublicBooking, { view, booked: { start: view.slots[0]!, end: '2026-11-16T09:30:00.000Z', email: 'mara@client.example' } })
    await expect.element(page.getByRole('heading', { name: 'Booked' })).toBeVisible()
    await expect.element(page.getByText(/goes to mara@client.example/)).toBeVisible()
    a.unmount()
    const b = render(PublicBooking, { view, shown: { error: 'This time is no longer free. Pick another one.', agent: null } })
    await expect.element(page.getByRole('alert')).toHaveTextContent(/no longer free/)
    b.unmount()
    const c = render(PublicBooking, { view: null })
    await expect.element(page.getByRole('heading', { name: 'This booking page does not exist' })).toBeVisible()
    c.unmount()
    render(PublicBooking, { view: { ...view, slots: [] } })
    await expect.element(page.getByText('No free times right now. Check back later.')).toBeVisible()
  })
})
