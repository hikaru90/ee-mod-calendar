/**
 * Port `calls.scheduler` as calendar uses it (Calls provides it; plan/phase-module-releases.md §11):
 * a call on an event is booked through Calls' own schedule, as the same person. Calls is its own
 * module, so calendar never imports it; these are the port's types as Calls states them today
 * ($lib/ports/calls in the core). When Calls publishes them on the SDK
 * (eigen-sdk/official, published/calls/ports.ts), this file becomes a re-export of that copy.
 */
export type CallsRefusalCode = 'not_found' | 'forbidden' | 'invalid' | 'conflict' | 'not_configured' | 'unavailable'

export type CallsBooking = {
  title: string
  startsAt: Date
  durationMinutes: number
  memberIds: string[]
  guests: string[]
  timeZone: string
  externalUrl: string | null
  /** The meeting's agenda (itinerary) in order; Calls checks it. Absent: none. */
  agenda?: Array<{ title: string; plannedMinutes: number | null }>
}

export type CallsScheduler = {
  book(
    userId: string,
    input: CallsBooking,
  ): Promise<{ ok: true; callId: string; invited: number } | { ok: false; code: CallsRefusalCode; message: string }>
  canJoin(userId: string, callId: string): Promise<boolean>
  inviteGuests(
    userId: string,
    callId: string,
    input: { guests: string[]; timeZone: string },
  ): Promise<{ ok: true; invited: number } | { ok: false; code: CallsRefusalCode; message: string }>
  /** Move a meeting this person set up to a new time (calls.reschedule). */
  reschedule(
    userId: string,
    callId: string,
    input: { startsAt: Date; durationMinutes: number; timeZone: string },
  ): Promise<{ ok: true } | { ok: false; code: CallsRefusalCode; message: string }>
  /** Call off a planned meeting this person set up (calls.cancel); one that started or ended refuses (conflict). */
  cancel(userId: string, callId: string): Promise<{ ok: true } | { ok: false; code: CallsRefusalCode; message: string }>
}
