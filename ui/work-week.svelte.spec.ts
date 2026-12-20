import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { setIslandTestHost } from 'eigen-sdk/official/ui/island-test'
import WeekViewToggle from './week-view-toggle.svelte'
import WorkDaysSetting from './work-days-setting.svelte'

describe('the work week settings', () => {
  it('“Work week | Full week” sits side by side: each posts its own view, the shown one pressed', async () => {
    const r = render(WeekViewToggle, { week: 'work' })
    const work = page.getByRole('button', { name: 'Work week' })
    const full = page.getByRole('button', { name: 'Full week' })
    await expect.element(work).toHaveAttribute('aria-pressed', 'true')
    await expect.element(full).toHaveAttribute('aria-pressed', 'false')
    await expect.element(work).toHaveValue('work')
    await expect.element(full).toHaveValue('full')
    await r.rerender({ week: 'full' })
    await expect.element(full).toHaveAttribute('aria-pressed', 'true')
    await expect.element(work).toHaveAttribute('aria-pressed', 'false')
  })

  it('an admin ticks the work days', async () => {
    const host = setIslandTestHost()
    render(WorkDaysSetting, { days: ['MO', 'TU'] })
    const monday = page.getByRole('button', { name: 'Monday' })
    const saturday = page.getByRole('button', { name: 'Saturday' })
    await expect.element(monday).toHaveAttribute('aria-pressed', 'true')
    await expect.element(saturday).toHaveAttribute('aria-pressed', 'false')
    await saturday.click()
    await expect.element(saturday).toHaveAttribute('aria-pressed', 'true')
    const form = document.querySelector<HTMLFormElement>('[data-testid="calendar-work-days"]')!
    expect(new FormData(form).getAll('day')).toEqual(['MO', 'TU', 'SA'])
    expect(form.getAttribute('action')).toBe('?/workDays')
    await expect.poll(() => host.submissions.length).toBe(1)
    expect(host.submissions[0]).toMatchObject({ action: '?/workDays', fields: { day: ['MO', 'TU', 'SA'] } })
  })
})
