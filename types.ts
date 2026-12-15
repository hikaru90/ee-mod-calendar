import type { Weekday } from './recurrence'
import { m } from './m'

/**
 * Calendar values and the shapes the pages and tools read (pure; shared by
 * server and browser). plan/calendar.md §2: per event, colleagues see the
 * title + time (company), "Busy" + time (busy) or "Out of office" + time
 * (private). New events default to busy.
 */

export const VISIBILITIES = ['company', 'busy', 'private'] as const
export type Visibility = (typeof VISIBILITIES)[number]

export const DEFAULT_VISIBILITY: Visibility = 'busy'

export const EVENT_STATUSES = ['confirmed', 'tentative', 'cancelled'] as const
export type EventStatus = (typeof EVENT_STATUSES)[number]

export const EVENT_SOURCES = ['local', 'google', 'microsoft', 'email_proposal'] as const
export type EventSource = (typeof EVENT_SOURCES)[number]

export const ATTENDEE_ROLES = ['required', 'optional'] as const
export type AttendeeRole = (typeof ATTENDEE_ROLES)[number]

export const RSVPS = ['needs_action', 'accepted', 'declined', 'tentative'] as const
export type Rsvp = (typeof RSVPS)[number]

/** What a colleague invited to an event answers (wish 17cd2907, calendar.respond): Accept, Maybe, Decline. */
export const RESPONSES = ['accepted', 'tentative', 'declined'] as const
export type Response = (typeof RESPONSES)[number]

/** Where a guest comes from: added here, or read from the owner's connected Google / Microsoft calendar. */
export const GUEST_ORIGINS = ['local', 'sync'] as const
export type GuestOrigin = (typeof GUEST_ORIGINS)[number]

export const CALENDAR_LIMITS = {
  title: 300,
  notes: 5000,
  location: 300,
  attendees: 100,
  attendeeName: 200,
  email: 320,
  /** The longest range one read covers (a month view shows six weeks). */
  rangeDays: 62,
  /** The most colleagues one availability read covers. */
  freeBusyMembers: 50,
} as const

/**
 * Reminders (plan/calendar.md K3, Contribute df14e05a): a push to the phone
 * this many minutes before an event starts — each person's own choice, the
 * same for every timed event they own or are a guest of (not declined).
 * 0 = when it starts; null = no reminders. 10 minutes until they choose.
 */
export const REMINDER_CHOICES = [0, 5, 10, 15, 30, 60] as const
export type ReminderMinutes = (typeof REMINDER_CHOICES)[number]
export const DEFAULT_REMINDER_MINUTES: ReminderMinutes = 10

/** The week view: the company's work days (the default), or all seven days. */
export const WEEK_VIEWS = ['work', 'full'] as const
export type WeekView = (typeof WEEK_VIEWS)[number]
/** The company's work days until an admin chooses others. */
export const DEFAULT_WORK_DAYS: readonly Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR']

/** Where a call on an event is joined (the Calls screen; it opens another provider's link itself). */
export const callJoinPath = (callId: string): string => `/calls/${encodeURIComponent(callId)}`

/** Where the event's meeting gets its agenda ahead of time (Calls' /calls opens its agenda editor). */
export const callAgendaPath = (callId: string): string => `/calls?agenda=${encodeURIComponent(callId)}`

/** What a colleague sees instead of the title. */
export const LIMITED_TITLE = { busy: 'Busy', private: 'Out of office' } as const satisfies Record<Exclude<Visibility, 'company'>, string>

/** The visibility choices as the dialog explains them. */
export const VISIBILITY_COPY: Record<Visibility, { label: () => string; colleagues: () => string }> = {
  company: { label: m.calendar_visibility_company, colleagues: m.calendar_visibility_company_colleagues },
  busy: { label: m.calendar_busy, colleagues: m.calendar_visibility_busy_colleagues },
  private: { label: m.calendar_visibility_private, colleagues: m.calendar_visibility_private_colleagues },
}

export type AttendeeDto = {
  memberId: string | null
  email: string | null
  /** A member's name, an external guest's name, or their address. */
  name: string
  role: AttendeeRole
  rsvp: Rsvp
}

/** One event (a single event, a series, or one changed instance of a series) as its owner and guests see it. */
export type EventDto = {
  id: string
  ownerId: string
  ownerName: string
  title: string
  notes: string | null
  location: string | null
  /** UTC instants (an all-day event: midnight to midnight after its last day, in timeZone). */
  start: string
  end: string
  allDay: boolean
  timeZone: string
  /** Wall times in timeZone (`YYYY-MM-DDTHH:mm`), or days with an inclusive end for an all-day event. */
  localStart: string
  localEnd: string
  visibility: Visibility
  status: EventStatus
  /** The series' rule; null for a single event and for a changed instance. */
  rrule: string | null
  /** A changed instance: its series and the instance start it replaces. */
  seriesId: string | null
  originalStart: string | null
  attendees: AttendeeDto[]
  /** The video call it carries (Calls), and where to join it; null without one. */
  callId: string | null
  joinUrl: string | null
  source: EventSource
  /** Only the owner (or the agent working for them) changes or deletes it. */
  canEdit: boolean
  /** The viewer's own answer when a colleague invited them (Accept / Maybe / Decline); null for the owner and everyone else. */
  myResponse: Rsvp | null
}

/**
 * One occurrence on a calendar. The owner and member guests see it in full
 * (`event` set); everyone else sees the title (company) or "Busy" / "Out of
 * office" and the time, and nothing else (`event` null).
 */
export type OccurrenceDto = {
  key: string
  start: string
  end: string
  allDay: boolean
  ownerId: string
  ownerName: string
  view: 'full' | Visibility
  title: string
  status: EventStatus
  /** A recurring instance: its start within the series (to change or delete just this one). */
  occurrenceStart: string | null
  event: EventDto | null
}

/** A colleague's time as availability shows it: busy or out of office, with the title only for a company-visible event. */
export type BusyBlockDto = {
  start: string
  end: string
  allDay: boolean
  kind: 'busy' | 'out_of_office'
  title: string | null
}

export type FreeBusyDto = { memberId: string; name: string; blocks: BusyBlockDto[] }

export type MemberOption = { id: string; name: string }

/** An appointment found agreed in a mail (K7), as its mailbox holder sees it. */
export type ProposalDto = {
  id: string
  state: 'open' | 'accepted' | 'dismissed'
  title: string
  /** UTC instants. */
  start: string
  end: string
  timeZone: string
  /** Wall times in timeZone (`YYYY-MM-DDTHH:mm`), or days with an inclusive end when all-day. */
  localStart: string
  localEnd: string
  location: string | null
  /** How to join, as the mail says it. */
  call: string | null
  /** The people outside the company it is with (they get the invitation). */
  attendees: Array<{ email: string; name: string | null }>
  /** The event made on accept. */
  eventId: string | null
  /** A real invitation (text/calendar): who organises it. Null = an appointment found in the mail's text. */
  organizer: { email: string; name: string | null } | null
  allDay: boolean
  rrule: string | null
  /** An updated invitation: Accept changes this event instead of adding one. */
  replacesEventId: string | null
  /** The mail it was found in. */
  mail: { messageId: string; mailboxId: string; subject: string; from: { name: string | null; address: string } }
}
