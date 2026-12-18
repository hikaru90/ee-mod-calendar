import type { CalendarCallEvent } from './published/ports'
import { personLocale } from 'eigen-sdk/official'
import { CalendarError } from './errors'
import { placeCallEvent } from './event-calls'
import { calendarDeps } from './live'

/**
 * The `calendar.call-events` port's live side (wish 1f63200c): a call set up
 * in Calls becomes its host's event. Calendar's own refusal comes back as its
 * sentence in the host's language (Calls reports it with the call); anything else stays a failure.
 */
export async function placeCallInCalendar(
  userId: string,
  event: CalendarCallEvent,
): Promise<{ ok: true; eventId: string } | { ok: false; message: string }> {
  try {
    const placed = await placeCallEvent(await calendarDeps(), userId, event)
    return { ok: true, eventId: placed.id }
  } catch (err) {
    if (err instanceof CalendarError) return { ok: false, message: err.sentence(await personLocale(userId)) }
    throw err
  }
}
