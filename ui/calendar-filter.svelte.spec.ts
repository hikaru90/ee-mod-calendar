import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { setIslandTestHost } from 'eigen-sdk/official/ui/island-test'
import CalendarFilter from './calendar-filter.svelte'

const base = {
  view: 'week' as const,
  hrefOf: (v: string) => `/m/calendar?view=${v}&date=2026-12-22`,
  week: 'work' as const,
  members: [{ id: 'mira', name: 'Mira' }],
  selected: [] as string[],
  hidden: { view: 'week', date: '2026-12-22' },
}

describe('calendar-filter.svelte: everything the calendar shows, behind one button (owner 2026-12-22)', () => {
  it('opens view, week days and availability; nothing shows before', async () => {
    setIslandTestHost()
    render(CalendarFilter, base)
    await expect.element(page.getByTestId('calendar-filter')).not.toBeInTheDocument()
    await page.getByTestId('calendar-filter-open').click()
    await expect.element(page.getByTestId('calendar-filter-view-month')).toHaveAttribute('href', '/m/calendar?view=month&date=2026-12-22')
    await expect.element(page.getByTestId('calendar-filter-view-week')).toHaveAttribute('aria-current', 'page')
    await expect.element(page.getByTestId('calendar-week-full')).toHaveValue('full')
    const form = document.querySelector<HTMLFormElement>('[data-testid="availability-form"]')!
    await page.getByRole('checkbox', { name: 'Mira' }).click()
    expect(new FormData(form).getAll('with')).toEqual(['mira'])
    expect(new FormData(form).get('date')).toBe('2026-12-22')
  })

  it('leaves the week’s days out where there is nothing to choose, and counts the people picked', async () => {
    setIslandTestHost()
    render(CalendarFilter, { ...base, week: null, selected: ['mira'] })
    await expect.element(page.getByTestId('calendar-filter-open')).toHaveTextContent('1')
    await page.getByTestId('calendar-filter-open').click()
    await expect.element(page.getByTestId('availability-form')).toBeVisible()
    await expect.element(page.getByTestId('calendar-week-full')).not.toBeInTheDocument()
  })
})
