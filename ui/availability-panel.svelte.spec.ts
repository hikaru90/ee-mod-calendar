import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import AvailabilityPanel from './availability-panel.svelte'

describe('availability-panel.svelte', () => {
  it('shows each picked colleague’s day: busy, out of office, a company meeting’s title, or free', async () => {
    render(AvailabilityPanel, {
      days: ['2026-11-18'],
      timeZone: 'Europe/Berlin',
      clearHref: '/m/calendar?view=day&date=2026-11-18',
      people: [
        {
          memberId: 'ana',
          name: 'Ana Lind',
          blocks: [
            { start: '2026-11-18T08:00:00.000Z', end: '2026-11-18T09:00:00.000Z', allDay: false, kind: 'busy', title: 'Team sync' },
            { start: '2026-11-18T10:00:00.000Z', end: '2026-11-18T11:00:00.000Z', allDay: false, kind: 'busy', title: null },
            { start: '2026-11-18T13:00:00.000Z', end: '2026-11-18T14:00:00.000Z', allDay: false, kind: 'out_of_office', title: null },
          ],
        },
        { memberId: 'ben', name: 'Ben Ode', blocks: [] },
      ],
    })
    const ana = page.getByRole('article', { name: 'Ana Lind' })
    const blocks = await ana.getByTestId('availability-block').elements()
    expect(blocks.map((b) => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      '09:00–10:00 · Team sync',
      '11:00–12:00 · Busy',
      '14:00–15:00 · Out of office',
    ])
    await expect.element(page.getByRole('article', { name: 'Ben Ode' })).toHaveTextContent('Free')
  })

  // Picking people moved to the toolbar's availability picker (calendar 1.11.0 redesign); the panel only
  // shows them, with Hide availability back to the calendar as it was.
  it('hides availability by linking to the calendar without anyone picked', async () => {
    render(AvailabilityPanel, { days: ['2026-11-18'], timeZone: 'UTC', clearHref: '/m/calendar?view=week&date=2026-11-18', people: [] })
    await expect.element(page.getByTestId('availability-clear')).toHaveAttribute('href', '/m/calendar?view=week&date=2026-11-18')
  })
})
