import type { ReminderPush } from './reminders'

/**
 * Calendar reminders on the phone (plan/calendar.md K3): the live push for
 * the reminder tick. Each person's reminder is written in their own language
 * (Settings' UI language) with times in their own zone, and delivered to
 * their devices with notifications on (read in their own scope, like every
 * push to a person). An event with a call opens the call.
 */

export async function readerOf(memberId: string): Promise<{ locale: 'en' | 'de'; timeZone: string }> {
  const { withDbUser } = await import('$lib/server/db')
  const { memberUiLocale } = await import('$lib/server/members/language-db')
  const { getUserPreferredTimezone } = await import('$lib/server/memory/user-timezone')
  // Wish 1fa4af6f: the member's own language, else the company's default.
  const locale = await memberUiLocale(memberId)
  return withDbUser(memberId, async () => ({
    locale,
    timeZone: await getUserPreferredTimezone(memberId),
  }))
}

export const liveReminderPush: ReminderPush = async (memberId, reminder) => {
  const { reminderNotification } = await import('./reminders')
  const { pushToPerson } = await import('$lib/server/push/person')
  const payload = reminderNotification(reminder, await readerOf(memberId))
  const out = await pushToPerson(memberId, payload)
  if (out === null) return 'no_device'
  if (out.sent === 0)
    throw new Error(
      `no device took the reminder (${out.failed} failed, ${out.removed} gone): ${out.errors.join('; ')}`,
    )
  return 'sent'
}

/** One pass: send every calendar reminder that is due now. */
export async function sendCalendarReminders(now: Date = new Date()) {
  const { calendarDeps } = await import('./live')
  const { sendDueReminders } = await import('./reminders')
  return sendDueReminders(await calendarDeps(), liveReminderPush, now, {
    onError: (err, r) =>
      console.error('[calendar] reminder push failed (retried next tick)', {
        eventId: r.eventId,
        memberId: r.memberId,
        message: err instanceof Error ? err.message : String(err),
      }),
  })
}
