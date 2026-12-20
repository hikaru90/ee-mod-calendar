import { describe, expect, it } from 'vitest'
import { render } from 'vitest-browser-svelte'
import { page } from 'vitest/browser'
import { setIslandTestHost } from 'eigen-sdk/official/ui/island-test'
import ReminderSetting from './reminder-setting.svelte'

/** What the form would post (the page action reads reminderMinutes, the Select's hidden input). */
function posted(): FormDataEntryValue | null {
  const form = document.querySelector<HTMLFormElement>('[data-testid="calendar-reminder"]')
  if (!form) throw new Error('no reminder form')
  return new FormData(form).get('reminderMinutes')
}

describe('reminder-setting.svelte', () => {
  it('shows the person’s lead and posts the one picked, off included', async () => {
    const host = setIslandTestHost()
    render(ReminderSetting, { minutes: 10 })
    const select = page.getByRole('combobox', { name: 'Reminder' })
    await expect.element(select).toHaveTextContent('10 min before')
    expect(posted()).toBe('10')

    await select.click()
    await page.getByRole('option', { name: 'When it starts' }).click()
    await expect.element(select).toHaveTextContent('When it starts')
    expect(posted()).toBe('0')
    await expect.poll(() => host.submissions.length).toBe(1)
    expect(host.submissions[0]).toMatchObject({ action: '?/reminder', fields: { reminderMinutes: ['0'] } })

    await select.click()
    await page.getByRole('option', { name: 'No reminders' }).click()
    await expect.element(select).toHaveTextContent('No reminders')
    expect(posted()).toBe('off')
    await expect.poll(() => host.submissions.length).toBe(2)
    expect(host.submissions[1]).toMatchObject({ action: '?/reminder', fields: { reminderMinutes: ['off'] } })
  })

  it('off shows as off; a refused save shows the reason', async () => {
    render(ReminderSetting, {
      minutes: null,
      error: { error: 'A reminder is 0, 5, 10, 15, 30, 60 minutes before, or off', agent: null },
    })
    await expect.element(page.getByRole('combobox', { name: 'Reminder' })).toHaveTextContent('No reminders')
    expect(posted()).toBe('off')
    await expect.element(page.getByRole('alert')).toHaveTextContent(/A reminder is/)
  })
})
