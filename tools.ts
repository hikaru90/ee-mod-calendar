import type { ConnectionsDeps } from './sync/connections'
import { z } from 'zod'
import { actsAsMember, authOf, toolErrorCode, toolLocale, type ToolContext, type ToolDescriptor } from 'eigen-sdk/official'
import { calendarContext } from './context'
import { createBookingPage, listBookingPages, listBookings, updateBookingPage, BOOKING_LIMITS, type BookingDeps } from './booking'
import { CalendarError } from './errors'
import { addCall, callNotes, createEventWithCall, inviteToCall, removeCall } from './event-calls'
import { EVENT_PARSE_LIMITS, liveEventDecide, parseEventText, type EventDecide } from './event-parse'
import { CALENDAR_MODULE_ID } from './manifest'
import { acceptProposal, dismissProposal, openProposals, type ProposalDeps } from './proposals'
import { WEEKDAYS } from './recurrence'
import { reminderMinutes, setReminderMinutes } from './reminders'
import {
  colleagueChoices,
  createEvent,
  defaultVisibility,
  deleteEvent,
  freeBusy,
  listCalendar,
  setDefaultVisibility,
  setShowColleagues,
  setWeekView,
  showColleagues,
  setWorkDays,
  showWeekNumbers,
  respondToEvent,
  updateEvent,
  weekView,
  workDays,
  type Actor,
  type CalendarDeps,
  type EventInput,
} from './service'
import { createCalendarSyncTools } from './sync/tools'
import { CALENDAR_LIMITS, REMINDER_CHOICES, RESPONSES, VISIBILITIES, WEEK_VIEWS } from './types'

/**
 * calendar.* kernel tools: the agent's view of calendars and its hands in the
 * calendar of the person it works for. Every call runs through the calendar
 * service's rules:
 * - a person calls as themselves — also when the company brain acts for them
 *   (CB3: the principal IS the person), or through an agent key that belongs
 *   to them: their own calendar in full, colleagues only as availability;
 * - an agent principal that is no person has no calendar; it sees
 *   availability like any colleague (no private titles — the owner and
 *   admins get no more either) and writes nothing.
 * Every member reaches these tools (role 'member').
 * The writes (create / change / delete an event, a series or one occurrence;
 * accept or dismiss an appointment found in mail; the default visibility) are
 * the /m/calendar dialog's and the inbox's actions — the same service calls,
 * as the same person, never more; all but saving an event wait on the company's approval mode.
 */

export type CalendarToolDeps = {
  deps?: () => Promise<CalendarDeps>
  /** For an agent principal: the member it IS (an API key of a person), or null (live: a member lookup). */
  agentPerson?: (ctx: ToolContext) => Promise<string | null>
  /** Appointments found in mail (calendar + proposals + the mail side). */
  proposalDeps?: () => Promise<ProposalDeps>
  /** Booking pages (calendar + the booking tables). */
  bookingDeps?: () => Promise<BookingDeps>
  /** Google / Microsoft sync (K5/K6). */
  syncDeps?: () => Promise<ConnectionsDeps>
  /** Clef, for calendar.event_parse (live: decide / decideMany). */
  eventDecide?: EventDecide
  /** The contacts the caller may see, with an address (live: Contacts' `contacts.list` as the caller; none when it is off). */
  contacts?: (ctx: ToolContext) => Promise<Array<{ name: string; email: string }>>
  now?: () => Date
}

/**
 * Contacts is its own module, so the calendar reaches it the way any module does: its registry
 * read, as the caller, so Contacts' visibility rule decides. Off: no `contacts.list`, no contacts.
 */
async function liveContacts(ctx: ToolContext): Promise<Array<{ name: string; email: string }>> {
  let out: { contacts: { name: string; channels: { type: string; value: string }[] }[] }
  try {
    out = (await calendarContext().registry.execute('contacts.list', {}, ctx)) as typeof out
  } catch (err) {
    // Contacts not loaded: its tool is not in the registry (the kernel's unknown_tool), so no contacts.
    if (toolErrorCode(err) === 'unknown_tool') return []
    throw err
  }
  return out.contacts.flatMap((c) => c.channels.filter((ch) => ch.type === 'email').map((ch) => ({ name: c.name, email: ch.value })))
}

const parseInput = z
  .object({
    text: z.string().min(1).max(EVENT_PARSE_LIMITS.text).describe('the event in the person\'s own words, e.g. "next Tuesday from 2 to 3 lunch with Ana, every week"'),
    time_zone: z.string().min(1).describe('IANA zone the words are meant in, e.g. Europe/Berlin (the person\'s own)'),
  })
  .strict()

const showColleaguesInput = z.object({ on: z.boolean().describe('true = colleagues’ company and busy events show read-only in the person’s calendar') }).strict()
const weekViewInput = z.object({ week: z.enum(WEEK_VIEWS).describe('work = the company’s work days, full = all seven days') }).strict()
const workDaysInput = z.object({ days: z.array(z.enum(WEEKDAYS)).min(1).max(7).describe('the days the company works, e.g. ["MO","TU","WE","TH","FR"]') }).strict()

const DEFAULT_DAYS = 7
const instant = z.string().min(1).describe('ISO date-time, e.g. 2026-11-16T00:00:00Z')
const rangeFields = {
  from: instant
    .optional()
    .describe('start of the range (inclusive); defaults to the start of today (UTC)'),
  to: instant
    .optional()
    .describe(
      `end of the range (exclusive); defaults to ${DEFAULT_DAYS} days after from; at most ${CALENDAR_LIMITS.rangeDays} days`,
    ),
}
const listInput = z.object(rangeFields).strict()
const freeBusyInput = z
  .object({
    member_ids: z
      .array(z.string().min(1))
      .min(1)
      .max(CALENDAR_LIMITS.freeBusyMembers)
      .describe('the people (member ids, as members.list gives them)'),
    ...rangeFields,
  })
  .strict()

const role = z.enum(['required', 'optional']).optional()
const guest = z.union([
  z.object({ member_id: z.string().min(1).describe('a colleague (member id)'), role }).strict(),
  z
    .object({
      email: z.string().min(3).describe('someone outside the company'),
      name: z.string().optional(),
      role,
    })
    .strict(),
])
const eventFields = {
  title: z.string().describe('the event title'),
  all_day: z
    .boolean()
    .describe(
      'all-day: start/end are days (YYYY-MM-DD, inclusive end); else wall times YYYY-MM-DDTHH:mm',
    ),
  start: z
    .string()
    .min(1)
    .describe('wall time YYYY-MM-DDTHH:mm in time_zone, or the first day of an all-day event'),
  end: z
    .string()
    .min(1)
    .describe('wall time YYYY-MM-DDTHH:mm in time_zone, or the last day of an all-day event'),
  time_zone: z.string().min(1).describe('IANA zone, e.g. Europe/Berlin'),
  location: z.string().optional(),
  notes: z.string().optional(),
  visibility: z
    .enum(VISIBILITIES)
    .optional()
    .describe('what colleagues see; defaults to the person’s default visibility'),
  rrule: z
    .string()
    .nullable()
    .optional()
    .describe('repeat rule (RRULE text, e.g. FREQ=WEEKLY;BYDAY=MO); null = not repeating'),
  attendees: z
    .array(guest)
    .max(CALENDAR_LIMITS.attendees)
    .optional()
    .describe(
      'guests: colleagues ({member_id}) or people outside ({email, name?}); replaces the guest list',
    ),
}
const eventInput = z.object(eventFields).strict()
/** A new meeting's agenda (itinerary): Calls checks its limits (calls.schedule's agenda). */
const callAgenda = z
  .array(
    z
      .object({
        title: z.string().min(1),
        planned_minutes: z.number().int().min(1).optional().describe('the time planned for it'),
      })
      .strict(),
  )
  .optional()
  .describe('the meeting’s agenda (itinerary) points in order (title, planned_minutes), booked with the call')
const toCallAgenda = (points: z.infer<typeof callAgenda>) =>
  points?.map((p) => ({ title: p.title, plannedMinutes: p.planned_minutes ?? null }))
const createInput = z
  .object({
    ...eventFields,
    with_call: z
      .boolean()
      .optional()
      .describe('book a video call for the event (a timed event that does not repeat, with at least one guest); guests outside get the link by email'),
    call_link: z
      .string()
      .url()
      .optional()
      .describe('with with_call: another provider’s link (Zoom, Teams, Meet …) instead of our own call server'),
    agenda: callAgenda,
  })
  .strict()
const updateInput = z
  .object({
    id: z
      .string()
      .min(1)
      .describe('the event (an occurrence’s event.id, as calendar.list gives it)'),
    occurrence_start: instant
      .optional()
      .describe(
        'change only this occurrence of a series (its start, as calendar.list gives it); leave out for the whole event or series',
      ),
    title: eventFields.title.optional(),
    all_day: eventFields.all_day.optional(),
    start: eventFields.start.optional(),
    end: eventFields.end.optional(),
    time_zone: eventFields.time_zone.optional(),
    location: eventFields.location,
    notes: eventFields.notes,
    visibility: eventFields.visibility,
    rrule: eventFields.rrule,
    attendees: eventFields.attendees,
  })
  .strict()
const deleteInput = z
  .object({
    id: z.string().min(1),
    occurrence_start: instant
      .optional()
      .describe('delete only this occurrence of a series; leave out for the whole event or series'),
  })
  .strict()
const emptyInput = z.object({}).strict()
const proposalInput = z.object({ proposal_id: z.string().min(1) }).strict()
const acceptInput = z
  .object({
    proposal_id: z.string().min(1),
    event: eventInput
      .optional()
      .describe('the appointment as edited; leave out to accept it as found'),
  })
  .strict()
const visibilityInput = z.object({ visibility: z.enum(VISIBILITIES) }).strict()
const reminderInput = z
  .object({
    minutes: z
      .number()
      .int()
      .nullable()
      .describe(`minutes before each event: one of ${REMINDER_CHOICES.join(', ')} (0 = when it starts); null = no reminders`),
  })
  .strict()
const bookingWindow = z
  .object({
    weekday: z.number().int().min(0).max(6).describe('Monday = 0 … Sunday = 6'),
    start: z.string().describe('HH:mm, in the page’s time zone'),
    end: z.string().describe('HH:mm, after start'),
  })
  .strict()
const bookingFields = {
  title: z.string().min(1).describe('what guests book, e.g. "Intro call"'),
  duration_minutes: z.number().int().min(BOOKING_LIMITS.minDuration).max(BOOKING_LIMITS.maxDuration).describe('slot length in minutes'),
  windows: z.array(bookingWindow).min(1).max(BOOKING_LIMITS.windows).describe('the bookable windows per weekday'),
  time_zone: z.string().describe('IANA time zone of the windows, e.g. Europe/Berlin'),
  horizon_days: z.number().int().min(1).max(BOOKING_LIMITS.maxHorizonDays).optional().describe('how many days ahead guests can book (default 14)'),
  notice_minutes: z.number().int().min(0).max(BOOKING_LIMITS.maxNoticeMinutes).optional().describe('how long before a slot booking closes (default 120)'),
}
const createBookingPageInput = z.object(bookingFields).strict()
const updateBookingPageInput = z
  .object({
    id: z.string().min(1).describe('the booking page'),
    ...Object.fromEntries(Object.entries(bookingFields).map(([k, v]) => [k, v.optional()])),
    active: z.boolean().optional().describe('false switches the public link off'),
  })
  .strict()
const listBookingsInput = z.object({ page_id: z.string().min(1).optional().describe('only this booking page') }).strict()
const bookingInput = (i: Record<string, unknown>) => ({
  title: i.title,
  durationMinutes: i.duration_minutes,
  windows: i.windows,
  timeZone: i.time_zone,
  horizonDays: i.horizon_days,
  noticeMinutes: i.notice_minutes,
})
const inviteToCallInput = z
  .object({
    id: z.string().min(1).describe('the event (a timed event that does not repeat)'),
    guests: z
      .array(z.object({ email: z.string().min(3), name: z.string().optional() }).strict())
      .min(1)
      .describe('people outside the company to send the meeting link to'),
    external_url: z
      .string()
      .url()
      .optional()
      .describe('when the event has no call yet: book it on another provider’s link instead of our own call server'),
  })
  .strict()
const addCallInput = z
  .object({
    id: z.string().min(1).describe('the event (a timed event that does not repeat)'),
    call_id: z
      .string()
      .min(1)
      .optional()
      .describe('link a call the person is already in (calls.list) instead of booking one'),
    external_url: z
      .string()
      .url()
      .optional()
      .describe('book it on another provider’s link (Zoom, Teams, Meet …) instead of our own call server'),
    agenda: callAgenda,
  })
  .strict()
const eventIdInput = z.object({ id: z.string().min(1) }).strict()

const respondInput = z
  .object({
    event_id: z.string().min(1),
    response: z.enum(RESPONSES).describe('accepted, tentative (maybe) or declined'),
  })
  .strict()

type EventFields = Partial<z.infer<typeof eventInput>>

/** Tool fields → the service's EventInput (only what was sent; the service validates). */
function toEventInput(i: EventFields): EventInput {
  const out: EventInput = {}
  if (i.title !== undefined) out.title = i.title
  if (i.all_day !== undefined) out.allDay = i.all_day
  if (i.start !== undefined) out.start = i.start
  if (i.end !== undefined) out.end = i.end
  if (i.time_zone !== undefined) out.timeZone = i.time_zone
  if (i.location !== undefined) out.location = i.location
  if (i.notes !== undefined) out.notes = i.notes
  if (i.visibility !== undefined) out.visibility = i.visibility
  if (i.rrule !== undefined) out.rrule = i.rrule
  if (i.attendees !== undefined)
    out.attendees = i.attendees.map((g) =>
      'member_id' in g
        ? { memberId: g.member_id, role: g.role }
        : { email: g.email, name: g.name, role: g.role },
    )
  return out
}

/**
 * The dialog's event (form.ts) as calendar.create_event / update_event take it — the reverse of
 * toEventInput, so /m/calendar's Save runs the same registry tool as `ee` and the agent. Unset
 * fields and an empty visibility (= the person's default) are left out.
 */
export function eventToolFields(input: EventInput): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const keys = [
    ['title', 'title'],
    ['allDay', 'all_day'],
    ['start', 'start'],
    ['end', 'end'],
    ['timeZone', 'time_zone'],
    ['location', 'location'],
    ['notes', 'notes'],
    ['rrule', 'rrule'],
  ] as const
  for (const [from, to] of keys) if (input[from] !== undefined) out[to] = input[from]
  if (input.visibility !== undefined && input.visibility !== '') out.visibility = input.visibility
  if (Array.isArray(input.attendees))
    out.attendees = (input.attendees as Array<Record<string, unknown>>).map((g) =>
      typeof g.memberId === 'string'
        ? { member_id: g.memberId, ...(g.role === undefined ? {} : { role: g.role }) }
        : {
            email: g.email,
            ...(g.name === undefined ? {} : { name: g.name }),
            ...(g.role === undefined ? {} : { role: g.role }),
          },
    )
  return out
}

async function liveDeps(): Promise<CalendarDeps> {
  const { calendarDeps } = await import('./live')
  return calendarDeps()
}

async function liveProposalDeps(): Promise<ProposalDeps> {
  const { proposalDeps } = await import('./mail-live')
  return proposalDeps()
}

/** An agent principal that IS a person (their API key): that member's id, else null. */
async function liveBookingDeps(): Promise<BookingDeps> {
  const { bookingDeps } = await import('./live')
  return bookingDeps()
}

async function liveSyncDeps(): Promise<ConnectionsDeps> {
  const { syncDeps } = await import('./sync/live')
  return syncDeps()
}

async function liveAgentPerson(ctx: ToolContext): Promise<string | null> {
  return (await authOf(calendarContext()).roleOf(ctx.principal.id)) ? ctx.principal.id : null
}

/** A Calendar refusal from a tool reads in its caller's language (a person's own, else the company's). */
function inCallersLanguage(tools: ToolDescriptor[]): ToolDescriptor[] {
  return tools.map((tool) => ({
    ...tool,
    handler: async (ctx, input) => {
      try {
        return await tool.handler(ctx, input)
      } catch (err) {
        if (!(err instanceof CalendarError)) throw err
        err.message = err.sentence(await toolLocale(ctx))
        throw err
      }
    },
  }))
}

export function createCalendarTools(opts: CalendarToolDeps = {}): ToolDescriptor[] {
  const deps = opts.deps ?? liveDeps
  const agentPerson = opts.agentPerson ?? liveAgentPerson
  const proposalDeps = opts.proposalDeps ?? liveProposalDeps
  const bookingDeps = opts.bookingDeps ?? liveBookingDeps
  const clock = opts.now ?? (() => new Date())
  const syncDeps = opts.syncDeps ?? liveSyncDeps
  const eventDecide = opts.eventDecide ?? liveEventDecide
  const contacts = opts.contacts ?? liveContacts

  async function actorOf(ctx: ToolContext): Promise<Actor> {
    // A person — themselves, or the brain acting as them (CB3: the principal IS the person).
    // An AI co-worker is its own seat (plan/phase-ai-coworkers.md §3), never company-wide.
    if (actsAsMember(ctx.principal)) return { kind: 'user', userId: ctx.principal.id }
    const person = await agentPerson(ctx)
    return person ? { kind: 'user', userId: person } : { kind: 'agent', id: ctx.principal.id }
  }

  /** from/to together, or neither (today, UTC, for DEFAULT_DAYS days). */
  function rangeOf(i: { from?: string; to?: string }): { from: string; to: string } {
    if ((i.from === undefined) !== (i.to === undefined))
      throw new CalendarError('invalid', 'calendar_err_range_together')
    if (i.from !== undefined && i.to !== undefined) return { from: i.from, to: i.to }
    const today = new Date(`${clock().toISOString().slice(0, 10)}T00:00:00Z`)
    return {
      from: today.toISOString(),
      to: new Date(today.getTime() + DEFAULT_DAYS * 86_400_000).toISOString(),
    }
  }

  return inCallersLanguage([
    {
      name: 'calendar.list',
      module: CALENDAR_MODULE_ID,
      summary:
        'The calendar of the person you work for: their events and the ones they are invited to, one entry per occurrence (recurring series expanded), with title, time, time zone, location, guests and visibility (view: full, event set). Unless they turned "Show colleagues’ events" off (calendar.settings_get show_colleagues), also colleagues’ events read-only as colleagues may see them: view company = title and time, view busy = "Busy" and time with the colleague’s name (ownerName), never private ones; event is null for these. For other people’s availability use calendar.free_busy.',
      auditClass: 'read',
      inputSchema: listInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        const range = rangeOf(listInput.parse(input))
        return {
          ...range,
          occurrences: await listCalendar(await deps(), await actorOf(ctx), range),
        }
      },
    },
    {
      name: 'calendar.free_busy',
      module: CALENDAR_MODULE_ID,
      summary:
        'When colleagues are busy: per person, the blocks their events take — "busy" (with the title only for a company-visible event) or "out_of_office" (a private event). Use it to find a time that suits everyone.',
      auditClass: 'read',
      inputSchema: freeBusyInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        const i = freeBusyInput.parse(input)
        const range = rangeOf(i)
        return {
          ...range,
          people: await freeBusy(await deps(), await actorOf(ctx), {
            memberIds: i.member_ids,
            ...range,
          }),
        }
      },
    },
    {
      name: 'calendar.proposals',
      module: CALENDAR_MODULE_ID,
      summary:
        'Appointments found agreed in the person’s own mail, still open: title, time, place, how to join, the people outside it is with, and the mail it came from. Accept with calendar.accept_proposal or dismiss with calendar.dismiss_proposal.',
      auditClass: 'read',
      inputSchema: emptyInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        emptyInput.parse(input)
        return { proposals: await openProposals(await proposalDeps(), await actorOf(ctx)) }
      },
    },
    {
      name: 'calendar.settings_get',
      module: CALENDAR_MODULE_ID,
      summary:
        'The calendar settings of the person you work for: the default visibility of new events, whether week numbers show, how many minutes before an event their phone is reminded (null = no reminders), whether their week shows the work days or all seven days (week_view: work or full), and whether colleagues’ events show in their calendar (show_colleagues); plus the company’s work days (work_days).',
      auditClass: 'read',
      inputSchema: emptyInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        emptyInput.parse(input)
        const [d, actor] = [await deps(), await actorOf(ctx)]
        return {
          default_visibility: await defaultVisibility(d, actor),
          week_numbers: await showWeekNumbers(d, actor),
          reminder_minutes: await reminderMinutes(d, actor),
          week_view: await weekView(d, actor),
          show_colleagues: await showColleagues(d, actor),
          work_days: await workDays(d),
        }
      },
    },
    {
      name: 'calendar.booking_pages',
      module: CALENDAR_MODULE_ID,
      summary:
        'The booking pages of the person you work for (like Google/Teams booking pages): title, slot length, bookable windows, time zone, whether it is on, and its public link path (/book/<slug>; put the company origin in front).',
      auditClass: 'read',
      inputSchema: z.object({}).strict(),
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx) => ({ pages: await listBookingPages(await bookingDeps(), await actorOf(ctx)) }),
    },
    {
      name: 'calendar.bookings',
      module: CALENDAR_MODULE_ID,
      summary: 'The times guests booked on the booking pages of the person you work for (one page with page_id), soonest first: guest name and email, start, end, the calendar event.',
      auditClass: 'read',
      inputSchema: listBookingsInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => ({
        bookings: await listBookings(await bookingDeps(), await actorOf(ctx), { pageId: listBookingsInput.parse(input).page_id }),
      }),
    },
    {
      name: 'calendar.event_parse',
      module: CALENDAR_MODULE_ID,
      summary:
        'Turn a description of an event in the person\'s own words ("next Tuesday from 2 to 3 lunch with Ana, every week") into the event\'s fields — title, day, start and end (or all day), repeat, guests (colleagues and contacts), place, visibility, a video call. The decision model picks each field from its closed set; nothing is saved. Fields not said are null. Review them, then calendar.create_event.',
      auditClass: 'read',
      inputSchema: parseInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        const i = parseInput.parse(input)
        const actor = await actorOf(ctx)
        if (actor.kind !== 'user') throw new CalendarError('forbidden', 'calendar_err_parse_person_only')
        const d = await deps()
        return {
          event: await parseEventText(
            {
              decide: eventDecide,
              members: () => colleagueChoices(d, actor.userId),
              contacts: () => contacts(ctx),
              now: clock,
            },
            actor.userId,
            { text: i.text, timeZone: i.time_zone },
          ),
        }
      },
    },
    {
      name: 'calendar.call_notes',
      module: CALENDAR_MODULE_ID,
      summary:
        'After an event’s video call: its summary (the call’s shared recap, calls.recap_get) and its transcript with the call’s chat, merged by time (calls.transcript_read), read as the person you work for under Calls’ rules — a part they may not read is `readable: false` (the transcript: only people who joined the call); `recap.text` null: no summary written yet (calls.transcript_summary writes it). For an event that carries a call (event.callId).',
      auditClass: 'read',
      inputSchema: eventIdInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => ({
        notes: await callNotes(await deps(), await actorOf(ctx), eventIdInput.parse(input).id),
      }),
    },
    {
      name: 'calendar.create_event',
      module: CALENDAR_MODULE_ID,
      summary:
        'Add an event to the calendar of the person you work for — title, time, place, notes, once or repeating (rrule), with colleagues and people outside as guests, optionally with a video call (with_call) and its agenda (itinerary). Visibility defaults to their default.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { title?: string }) => `Added "${input.title ?? ''}" to the calendar`,
      inputSchema: createInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        const { with_call, call_link, agenda, ...fields } = createInput.parse(input)
        if (call_link !== undefined && !with_call) throw new CalendarError('invalid', 'calendar_err_call_link_needs_call')
        if (agenda !== undefined && agenda.length > 0 && !with_call) throw new CalendarError('invalid', 'calendar_err_agenda_needs_call')
        const d = await deps()
        const actor = await actorOf(ctx)
        return {
          event: with_call
            ? await createEventWithCall(d, actor, toEventInput(fields), { externalUrl: call_link, agenda: toCallAgenda(agenda) })
            : await createEvent(d, actor, toEventInput(fields)),
        }
      },
    },
    {
      name: 'calendar.update_event',
      module: CALENDAR_MODULE_ID,
      summary:
        'Change an event of the person you work for: the whole event or series, or with occurrence_start just that one occurrence of a series. Send only the fields that change (start, end, all_day and time_zone together). Moving an event with a video call moves the call with it (its people and guests are told); if Calls refuses, nothing is saved.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { id?: string }) => `Changed calendar event ${input.id ?? ''}`.trim(),
      inputSchema: updateInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        const { id, occurrence_start, ...fields } = updateInput.parse(input)
        const scope = occurrence_start ? { occurrenceStart: occurrence_start } : {}
        return {
          event: await updateEvent(
            await deps(),
            await actorOf(ctx),
            id,
            toEventInput(fields),
            scope,
          ),
        }
      },
    },
    {
      name: 'calendar.delete_event',
      module: CALENDAR_MODULE_ID,
      summary:
        'Delete an event of the person you work for — the whole event or series, or with occurrence_start one occurrence of a series. A video call they set up on it is called off (it leaves upcoming calls; its people are told).',
      auditClass: 'mutate',
      approvalRisk: 'destructive',
      activity: (input: { id?: string }) => `Deleted calendar event ${input.id ?? ''}`.trim(),
      inputSchema: deleteInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        const i = deleteInput.parse(input)
        await deleteEvent(
          await deps(),
          await actorOf(ctx),
          i.id,
          i.occurrence_start ? { occurrenceStart: i.occurrence_start } : {},
        )
        return { deleted: i.id }
      },
    },
    {
      name: 'calendar.accept_proposal',
      module: CALENDAR_MODULE_ID,
      summary:
        'Accept an appointment found in the person’s mail (calendar.proposals): it goes on their calendar and the people outside get an invitation from their mailbox; when it came as a calendar invitation, its organiser gets the answer "accepted" instead. Optionally with the event as edited.',
      auditClass: 'external',
      approvalRisk: 'external',
      activity: (input: { proposal_id?: string }) =>
        `Accepted the appointment ${input.proposal_id ?? ''} found in mail`.trim(),
      inputSchema: acceptInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        const i = acceptInput.parse(input)
        return acceptProposal(
          await proposalDeps(),
          await actorOf(ctx),
          i.proposal_id,
          i.event ? toEventInput(i.event) : undefined,
        )
      },
    },
    {
      name: 'calendar.dismiss_proposal',
      module: CALENDAR_MODULE_ID,
      summary:
        'Dismiss an appointment found in the person’s mail: nothing is added. When it came as a calendar invitation, its organiser gets the answer "declined" from the person’s mailbox.',
      auditClass: 'external',
      approvalRisk: 'external',
      activity: (input: { proposal_id?: string }) =>
        `Dismissed the appointment ${input.proposal_id ?? ''} found in mail`.trim(),
      inputSchema: proposalInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        const i = proposalInput.parse(input)
        await dismissProposal(await proposalDeps(), await actorOf(ctx), i.proposal_id)
        return { dismissed: i.proposal_id }
      },
    },
    {
      name: 'calendar.set_default_visibility',
      module: CALENDAR_MODULE_ID,
      summary:
        'What colleagues see of the person’s new events by default: company (title and time), busy, or private (out of office).',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { visibility?: string }) =>
        `Set the default visibility of new events to ${input.visibility ?? ''}`.trim(),
      inputSchema: visibilityInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => ({
        visibility: await setDefaultVisibility(
          await deps(),
          await actorOf(ctx),
          visibilityInput.parse(input).visibility,
        ),
      }),
    },
    {
      name: 'calendar.set_week_view',
      module: CALENDAR_MODULE_ID,
      summary: 'Which days the person’s week view shows: work (the company’s work days, the default) or full (all seven days). Remembered for them.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { week?: string }) => (input.week === 'full' ? 'Showed the full week in the calendar' : 'Showed the work week in the calendar'),
      inputSchema: weekViewInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => ({ week: await setWeekView(await deps(), await actorOf(ctx), weekViewInput.parse(input).week) }),
    },
    {
      name: 'calendar.set_show_colleagues',
      module: CALENDAR_MODULE_ID,
      summary:
        'Whether colleagues’ events show read-only in the person’s calendar (and in calendar.list): company events with their title, busy ones as "Busy" with the colleague’s name, private ones never. On until they turn it off. Remembered for them.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { on?: boolean }) => (input.on ? 'Showed colleagues’ events in the calendar' : 'Hid colleagues’ events in the calendar'),
      inputSchema: showColleaguesInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => ({
        show_colleagues: await setShowColleagues(await deps(), await actorOf(ctx), showColleaguesInput.parse(input).on ? 'on' : 'off'),
      }),
    },
    {
      name: 'calendar.set_work_days',
      module: CALENDAR_MODULE_ID,
      summary: 'The days the company works (owner and admins only): what everyone’s week view shows until they switch to the full week. Monday to Friday until set.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { days?: string[] }) => `Set the company’s work days to ${(input.days ?? []).join(', ')}`.trim(),
      inputSchema: workDaysInput,
      permission: { roles: ['admin'] },
      handler: async (ctx, input) => ({ days: await setWorkDays(await deps(), await actorOf(ctx), workDaysInput.parse(input).days) }),
    },
    {
      name: 'calendar.set_reminder',
      module: CALENDAR_MODULE_ID,
      summary: `How many minutes before each of their events the person's phone gets a reminder (push): ${REMINDER_CHOICES.join(', ')} (0 = when it starts), or null for none. For an event with a call the reminder opens the call.`,
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { minutes?: number | null }) =>
        input.minutes === null
          ? 'Turned calendar reminders off'
          : `Set calendar reminders to ${input.minutes ?? ''} minutes before`,
      inputSchema: reminderInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => ({
        minutes: await setReminderMinutes(
          await deps(),
          await actorOf(ctx),
          reminderInput.parse(input).minutes,
        ),
      }),
    },
    {
      name: 'calendar.add_call',
      module: CALENDAR_MODULE_ID,
      summary:
        'Put a video call on an event of the person you work for: books a meeting for the event’s time with its guests (colleagues join from the event; guests outside the company get the call link by email), or links a call they are in (call_id). A booked meeting can get its agenda (itinerary) with it. Join from the event (event.joinUrl) or from its reminder. Timed events that don’t repeat only; moving the event moves the call with it.',
      auditClass: 'external',
      approvalRisk: 'external',
      activity: (input: { id?: string; call_id?: string }) =>
        input.call_id
          ? `Linked call ${input.call_id} to calendar event ${input.id ?? ''}`.trim()
          : `Booked a video call for calendar event ${input.id ?? ''}`.trim(),
      inputSchema: addCallInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        const i = addCallInput.parse(input)
        return {
          event: await addCall(await deps(), await actorOf(ctx), i.id, {
            callId: i.call_id,
            externalUrl: i.external_url,
            agenda: toCallAgenda(i.agenda),
          }),
        }
      },
    },
    {
      name: 'calendar.invite_to_call',
      module: CALENDAR_MODULE_ID,
      summary:
        'Send the meeting link of an event of the person you work for to people outside the company: they become guests of the event and get the video-call link by email. An event without a call gets one booked for its time; an address already invited is skipped.',
      auditClass: 'external',
      approvalRisk: 'external',
      activity: (input: { id?: string; guests?: unknown[] }) =>
        `Sent the meeting link of calendar event ${input.id ?? ''} to ${Array.isArray(input.guests) ? input.guests.length : 0} people`,
      inputSchema: inviteToCallInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        const i = inviteToCallInput.parse(input)
        return inviteToCall(await deps(), await actorOf(ctx), i.id, { guests: i.guests, externalUrl: i.external_url })
      },
    },
    {
      name: 'calendar.create_booking_page',
      module: CALENDAR_MODULE_ID,
      summary:
        'Make a booking page for the person you work for: bookable windows per weekday and a slot length. Its public link (no sign-in) shows the free slots from their calendar; a guest picks one with name and email, which puts an event with a video call on their calendar and mails the guest the join link.',
      auditClass: 'mutate',
      approvalRisk: 'external',
      activity: (input: { title?: string }) => `Made the booking page ${input.title ?? ''}`.trim(),
      inputSchema: createBookingPageInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => ({
        page: await createBookingPage(await bookingDeps(), await actorOf(ctx), bookingInput(createBookingPageInput.parse(input))),
      }),
    },
    {
      name: 'calendar.update_booking_page',
      module: CALENDAR_MODULE_ID,
      summary: 'Change a booking page of the person you work for: title, slot length, windows, time zone, how far ahead, the notice; active false switches its public link off (true back on).',
      auditClass: 'mutate',
      approvalRisk: 'external',
      activity: (input: { id?: string }) => `Changed booking page ${input.id ?? ''}`.trim(),
      inputSchema: updateBookingPageInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        const i = updateBookingPageInput.parse(input) as Record<string, unknown> & { id: string; active?: boolean }
        return { page: await updateBookingPage(await bookingDeps(), await actorOf(ctx), i.id, { ...bookingInput(i), active: i.active }) }
      },
    },
    {
      name: 'calendar.remove_call',
      module: CALENDAR_MODULE_ID,
      summary:
        'Take the video call off an event of the person you work for. A meeting they set up is called off (it leaves upcoming calls; its people are told); a colleague’s meeting they only linked stays, just the link goes.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { id?: string }) =>
        `Removed the call from calendar event ${input.id ?? ''}`.trim(),
      inputSchema: eventIdInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => ({
        event: await removeCall(await deps(), await actorOf(ctx), eventIdInput.parse(input).id),
      }),
    },
    {
      name: 'calendar.respond',
      module: CALENDAR_MODULE_ID,
      summary:
        'Answer an event a colleague invited the person you work for to: accepted, tentative (maybe) or declined. The organiser sees each guest’s answer; a declined event stays in the calendar, muted, and no longer counts as busy. For a repeating event it answers the whole series. Not for appointments found in mail (calendar.accept_proposal / calendar.dismiss_proposal).',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { event_id?: string; response?: string }) =>
        `Answered calendar event ${input.event_id ?? ''}: ${input.response ?? ''}`.trim(),
      inputSchema: respondInput,
      permission: { roles: ['admin', 'member', 'agent'] },
      handler: async (ctx, input) => {
        const i = respondInput.parse(input)
        return { event: await respondToEvent(await deps(), await actorOf(ctx), i.event_id, i.response) }
      },
    },
    ...createCalendarSyncTools({ deps: syncDeps, actorOf }),
  ])
}
