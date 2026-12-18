import type { CalendarDeps, EventInput } from './service'
import type { EventDto } from './types'
import type { CallTranscriptLine } from './calls-port'
import { CalendarError, label, type CalendarErrorParam } from './errors'
import type { CalendarErrorKey } from './error-messages'
import { assertOwner, cancelCallOf, personOf, createEvent, eventDto, mailable, membersById, namesFor, updateEvent, viewerOf, visibleRow, type Actor } from './service'
import { localOf } from './time'

/**
 * A call on an event (plan/calendar.md K3, Contribute df14e05a: "call
 * straight from the event"). An event carries at most one Calls meeting
 * (`call_id`): booked for the event's own slot with its guests — colleagues
 * join from the event, people outside get the call link by email (Calls'
 * invitation) — or a call the person is already in, linked. Join opens the
 * call screen (`joinUrl`), from the event and from its reminder.
 *
 * Calls is another module: the calendar reaches it through this port, wired
 * outside modules/ (src/lib/server/calendar/calls-port.ts), never by import.
 * Only timed events that don't repeat carry a call (a booked meeting has one
 * slot). Moving the event moves its call (calls.reschedule, wish f44d2867); deleting the event or
 * removing the call calls a meeting the person set up off (calls.cancel, wish 20c4a0ab).
 */

export type CallBooking = {
  title: string
  startsAt: Date
  durationMinutes: number
  /** Colleagues to invite (member guests who did not decline). */
  memberIds: string[]
  /** People outside the company (their addresses): they get the call link by email. */
  guests: string[]
  /** The event's zone: the invitation shows times in it. */
  timeZone: string
  /** Another provider's link (Zoom, Teams, Meet …) instead of a room of our own. */
  externalUrl: string | null
  /** The meeting's agenda (itinerary) in order, set with the booking; Calls checks it. Absent: none. */
  agenda?: AgendaPoints
}

/** Agenda points as typed for a new meeting (calls.schedule's agenda): a title and optional planned minutes. */
export type AgendaPoints = Array<{ title: string; plannedMinutes: number | null }>

export type CalendarCallsPort = {
  /** Book a meeting as this person (calls.schedule). A refusal is a CalendarError with Calls' reason. */
  book(userId: string, input: CallBooking): Promise<{ callId: string; invited: number }>
  /** Whether the person is in this call (can see and join it). */
  canJoin(userId: string, callId: string): Promise<boolean>
  /** Invite more people outside the company to a meeting this person set up: each gets the call link by email. */
  invite(userId: string, callId: string, input: { guests: string[]; timeZone: string }): Promise<{ invited: number }>
  /** Move a meeting this person set up to the event's new slot (calls.reschedule). A refusal is a CalendarError with Calls' reason. */
  reschedule(userId: string, callId: string, input: { startsAt: Date; durationMinutes: number; timeZone: string }): Promise<void>
  /**
   * Call off a planned meeting this person set up (calls.cancel). A colleague's meeting they only
   * linked (Calls: forbidden) is `not_theirs`, one that started or ended (Calls: conflict)
   * `not_planned`; any other refusal is a CalendarError with Calls' reason.
   */
  cancel(userId: string, callId: string): Promise<CallCancelOutcome>
  /**
   * What the call left behind, read as this person under Calls' own rules: its shared recap
   * (calls.recap_get) and its transcript (calls.transcript_read). A part this person may not read
   * is `readable: false`; a call they may not see at all is a not_found CalendarError.
   */
  notes(userId: string, callId: string): Promise<CallNotesRead>
}

export type CallNotesRead = {
  recap: { readable: false } | { readable: true; text: string | null }
  transcript: { readable: false } | { readable: true; lines: CallTranscriptLine[] }
}

/** An event's call, after it (wish: summaries and transcripts in the calendar): its recap and transcript. */
export type CallNotes = CallNotesRead & { eventId: string; callId: string }

/** What calling off an event's call came to (see CalendarCallsPort.cancel). */
export type CallCancelOutcome = 'cancelled' | 'not_theirs' | 'not_planned'

const invalid = (key: CalendarErrorKey, params?: Record<string, CalendarErrorParam>) => new CalendarError('invalid', key, params)

function callsOf(d: CalendarDeps): CalendarCallsPort {
  if (!d.calls) throw new Error('calendar: no Calls port is wired (CalendarDeps.calls), so an event cannot carry a call')
  return d.calls
}

function optionalId(value: unknown, label: CalendarErrorParam): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || value.trim().length > 200) throw invalid('calendar_err_must_be_text', { label })
  return value.trim()
}

/**
 * Add a call to the person's own event: link `callId` (a call they are in),
 * or book one for the event's slot (`externalUrl`: on another provider;
 * `agenda`: the meeting's itinerary, booked with it).
 */
export async function addCall(
  d: CalendarDeps,
  actor: Actor,
  rawId: unknown,
  input: { callId?: unknown; externalUrl?: unknown; agenda?: AgendaPoints },
): Promise<EventDto> {
  const v = await viewerOf(d, actor)
  const { row, guests } = await visibleRow(d, v, rawId)
  assertOwner(v, row)
  if (row.callId !== null) throw invalid('calendar_err_has_call')
  if (row.allDay) throw invalid('calendar_err_call_needs_start')
  if (row.rrule !== null || row.recurrenceId !== null) throw invalid('calendar_err_call_not_repeating')
  const owner = row.ownerId
  const linked = optionalId(input.callId, label('calendar_label_call_id'))
  const externalUrl = optionalId(input.externalUrl, label('calendar_label_call_link'))
  if (linked !== null && externalUrl !== null) throw invalid('calendar_err_call_or_link')
  const agenda = input.agenda !== undefined && input.agenda.length > 0 ? input.agenda : undefined
  if (linked !== null && agenda !== undefined) throw invalid('calendar_err_linked_call_agenda')
  const calls = callsOf(d)
  let callId: string
  let invited = 0
  if (linked !== null) {
    if (!(await calls.canJoin(owner, linked))) throw new CalendarError('not_found', 'calendar_err_call_not_found')
    callId = linked
  } else {
    const memberIds = guests.filter((g) => g.memberId !== null && g.rsvp !== 'declined').map((g) => g.memberId!)
    // Guests read from the connected calendar are not sent the link: Calendar never mails them.
    const emails = guests.filter((g) => mailable(g) && g.rsvp !== 'declined').map((g) => g.email!)
    if (memberIds.length === 0 && emails.length === 0) {
      throw invalid(
        guests.some((g) => g.origin === 'sync')
          ? 'calendar_err_synced_guests_not_mailed'
          : 'calendar_err_add_guest_first',
      )
    }
    const booked = await calls.book(owner, {
      title: row.title,
      startsAt: row.startsAt,
      durationMinutes: Math.round((row.endsAt.getTime() - row.startsAt.getTime()) / 60_000),
      memberIds,
      guests: emails,
      timeZone: row.timeZone,
      externalUrl,
      ...(agenda ? { agenda } : {}),
    })
    callId = booked.callId
    invited = booked.invited
  }
  const at = d.now ? d.now() : new Date()
  await d.store.updateEvent(row.id, { callId, updatedAt: at })
  await d.audit({ type: 'calendar.call_added', principalId: v.principalId, payload: { id: row.id, booked: linked === null, invited } })
  return eventDto({ ...row, callId, updatedAt: at }, guests, await namesFor(d, v, await membersById(d)), v)
}

/**
 * Take the call off the person's own event (wish 20c4a0ab): a meeting they set up is called off
 * first (calls.cancel — it leaves upcoming calls, its people are told); a colleague's meeting they
 * only linked stays, just the link goes. When Calls refuses otherwise, the event keeps its call.
 */
export async function removeCall(d: CalendarDeps, actor: Actor, rawId: unknown): Promise<EventDto> {
  const v = await viewerOf(d, actor)
  const { row, guests } = await visibleRow(d, v, rawId)
  assertOwner(v, row)
  if (row.callId === null) throw invalid('calendar_err_no_call')
  const outcome = await cancelCallOf(d, row)
  const at = d.now ? d.now() : new Date()
  await d.store.updateEvent(row.id, { callId: null, updatedAt: at })
  await d.audit({ type: 'calendar.call_removed', principalId: v.principalId, payload: { id: row.id, outcome } })
  return eventDto({ ...row, callId: null, updatedAt: at }, guests, await namesFor(d, v, await membersById(d)), v)
}

/**
 * A new event with a call (the dialog's "With a video call"): the event is
 * made, then the call booked for it; when booking fails the event is taken
 * back out, so nothing half-made stays.
 */
export async function createEventWithCall(
  d: CalendarDeps,
  actor: Actor,
  input: EventInput,
  call: { externalUrl?: unknown; agenda?: AgendaPoints },
): Promise<EventDto> {
  const event = await createEvent(d, actor, input)
  try {
    return await addCall(d, actor, event.id, call)
  } catch (err) {
    const row = await d.store.getEvent(event.id)
    if (row) {
      await d.store.deleteEvent(row.id)
      await d.audit({ type: 'calendar.event_deleted', principalId: (await viewerOf(d, actor)).principalId, payload: { id: row.id } })
    }
    throw err
  }
}

/**
 * Send the meeting link to people outside the company (Contribute e252d43d): the addresses become
 * guests of the person's own event and get the call link by email. An event with a call invites
 * just the newcomers (updateEvent does it, the same as adding guests in the event dialog; an
 * address already a guest is skipped); an event without one gets a call booked for its slot, and
 * the booking invites its guests. When the booking is refused, the guest list is put back.
 */
export async function inviteToCall(
  d: CalendarDeps,
  actor: Actor,
  rawId: unknown,
  input: { guests: unknown; externalUrl?: unknown },
): Promise<{ event: EventDto; invited: number }> {
  const v = await viewerOf(d, actor)
  const { row, guests: before } = await visibleRow(d, v, rawId)
  assertOwner(v, row)
  if (!Array.isArray(input.guests) || input.guests.length === 0) throw invalid('calendar_err_call_link_address')
  callsOf(d)
  const externalUrl = optionalId(input.externalUrl, label('calendar_label_call_link'))
  if (row.callId !== null && externalUrl !== null) {
    throw invalid('calendar_err_has_call_other_provider')
  }
  const kept = before.map((g) => (g.memberId !== null ? { memberId: g.memberId, role: g.role } : { email: g.email!, name: g.name ?? undefined, role: g.role }))
  const had = new Set(before.filter((g) => g.email !== null).map((g) => g.email!))
  const updated = await updateEvent(d, actor, row.id, { attendees: [...kept, ...(input.guests as unknown[])] })
  const after = await d.store.attendees([row.id])
  const newcomers = after.filter((a) => mailable(a) && !had.has(a.email!)).length
  if (row.callId !== null) return { event: updated, invited: newcomers }
  try {
    const event = await addCall(d, actor, row.id, { externalUrl })
    return { event, invited: after.filter((a) => mailable(a) && a.rsvp !== 'declined').length }
  } catch (err) {
    await d.store.replaceAttendees(row.id, before)
    throw err
  }
}

/**
 * The summary and transcript of an event's call, right in the calendar (wish: "call summaries
 * and transcripts in the calendar"): for whoever sees the event in full, read as that person
 * through Calls, which decides who reads what (the recap: every company member, a DM call's its
 * participants; the transcript: who joined the call). The agent on its own has no person to read
 * as and is refused.
 */
export async function callNotes(d: CalendarDeps, actor: Actor, rawId: unknown): Promise<CallNotes> {
  const v = await viewerOf(d, actor)
  const { row } = await visibleRow(d, v, rawId)
  if (row.callId === null) throw invalid('calendar_err_no_call')
  const notes = await callsOf(d).notes(personOf(v), row.callId)
  return { eventId: row.id, callId: row.callId, ...notes }
}

/** A call set up in Calls (its New call dialog or calls.schedule) to place in its host's calendar. */
export type CallEventInput = {
  callId: string
  title: string
  startsAt: Date
  endsAt: Date
  timeZone: string
  /** The colleagues invited to the call: guests of the event, so it is in their calendars too. */
  memberIds: string[]
  /** What the host wrote for the meeting: the event's notes. */
  notes?: string | null
}

/**
 * Wish 1f63200c: a call set up in Calls lands in the calendar — an event of
 * whoever set it up, at the call's slot, carrying the call (its Join), with
 * the invited colleagues as guests (it shows in their calendars). People
 * outside the company are not added: Calls already emailed them the link.
 */
export async function placeCallEvent(d: CalendarDeps, userId: string, input: CallEventInput): Promise<EventDto> {
  if (!(await callsOf(d).canJoin(userId, input.callId))) throw new CalendarError('not_found', 'calendar_err_call_not_found')
  const start = localOf(input.startsAt, input.timeZone)
  const end = localOf(input.endsAt, input.timeZone)
  return createEvent(d, { kind: 'user', userId }, {
    title: input.title,
    allDay: false,
    start: `${start.day}T${start.time}`,
    end: `${end.day}T${end.time}`,
    timeZone: input.timeZone,
    ...(input.notes ? { notes: input.notes } : {}),
    attendees: input.memberIds.filter((m) => m !== userId).map((memberId) => ({ memberId })),
    callId: input.callId,
  })
}
