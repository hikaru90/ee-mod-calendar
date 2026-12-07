import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import WeekViewToggle from './week-view-toggle.svelte'
import WorkDaysSetting from './work-days-setting.svelte'

describe('the work week settings', () => {
  it('the switch posts the other view', async () => {
    const r = render(WeekViewToggle, { week: 'work' })
    const toggle = page.getByRole('switch', { name: 'Show all seven days' })
    await expect.element(toggle).toHaveAttribute('aria-checked', 'false')
    await expect.element(toggle).toHaveValue('full')
    await r.rerender({ week: 'full' })
    await expect.element(toggle).toHaveAttribute('aria-checked', 'true')
    await expect.element(toggle).toHaveValue('work')
  })

  it('an admin ticks the work days', async () => {
    render(WorkDaysSetting, { days: ['MO', 'TU'] })
    await page.getByRole('checkbox', { name: 'Saturday' }).click()
    const form = document.querySelector<HTMLFormElement>('[data-testid="calendar-work-days"]')!
    expect(new FormData(form).getAll('day')).toEqual(['MO', 'TU', 'SA'])
    expect(form.getAttribute('action')).toBe('?/workDays')
  })
})
