import type { CalendarCallsPort } from './event-calls'
import type { CallsRefusalCode, CallsScheduler } from './calls-port'
import { calendarContext } from './context'
import { CalendarError } from './errors'

/**
 * Calendar ↔ Calls (plan/calendar.md K3): a call on an event is booked through Calls' own
 * schedule, as the same person, and a linked call must be one the person is in. Calls gives
 * Calendar the `calls.scheduler` port (plan/phase-module-releases.md §11), looked up at call
 * time. A Calls refusal comes back as a CalendarError carrying Calls' reason, so the dialog and
 * the tools show it.
 */

const CODE: Record<CallsRefusalCode, CalendarError['code']> = {
  not_found: 'not_found',
  forbidden: 'forbidden',
  invalid: 'invalid',
  conflict: 'invalid',
  not_configured: 'upstream',
  unavailable: 'upstream',
}

function refusal(out: { code: CallsRefusalCode; message: string }): CalendarError {
  const code = CODE[out.code]
  if (!code) throw new Error(`calendar: unmapped Calls error code "${out.code}"`)
  return new CalendarError(code, 'calendar_err_calls', { reason: out.message })
}

const refusalNotFound = () => new CalendarError('not_found', 'calendar_err_call_not_found')

const scheduler = () => calendarContext().ports.get<CallsScheduler>('calls.scheduler')

export function liveCalendarCalls(): CalendarCallsPort {
  return {
    async book(userId, input) {
      const out = await (await scheduler()).book(userId, input)
      if (out.ok) return { callId: out.callId, invited: out.invited }
      throw refusal(out)
    },
    async invite(userId, callId, input) {
      const out = await (await scheduler()).inviteGuests(userId, callId, input)
      if (out.ok) return { invited: out.invited }
      throw refusal(out)
    },
    async reschedule(userId, callId, input) {
      const out = await (await scheduler()).reschedule(userId, callId, input)
      if (!out.ok) throw refusal(out)
    },
    async cancel(userId, callId) {
      const out = await (await scheduler()).cancel(userId, callId)
      if (out.ok) return 'cancelled'
      if (out.code === 'forbidden') return 'not_theirs'
      if (out.code === 'conflict') return 'not_planned'
      throw refusal(out)
    },
    async canJoin(userId, callId) {
      return (await scheduler()).canJoin(userId, callId)
    },
    async notes(userId, callId) {
      const calls = await scheduler()
      const [recap, transcript] = await Promise.all([calls.recap(userId, callId), calls.transcript(userId, callId)])
      // A call this person may not see at all: the event's call is not found for them.
      if (!recap.ok && recap.code === 'not_found') throw refusalNotFound()
      if (!recap.ok && recap.code !== 'forbidden') throw refusal(recap)
      if (!transcript.ok && transcript.code !== 'forbidden' && transcript.code !== 'not_found') throw refusal(transcript)
      return {
        recap: recap.ok ? { readable: true, text: recap.recap } : { readable: false },
        transcript: transcript.ok ? { readable: true, lines: transcript.lines } : { readable: false },
      }
    },
  }
}
