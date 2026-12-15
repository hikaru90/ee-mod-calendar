import type { Weekday } from './recurrence'
import type { AttendeeRole, EventSource, EventStatus, GuestOrigin, Rsvp, Visibility } from './types'

/** A stored event: a single event, a series (rrule set) or a changed instance of a series (recurrenceId set). */
export type EventRow = {
  id: string
  ownerId: string
  title: string
  notes: string | null
  startsAt: Date
  endsAt: Date
  timeZone: string
  allDay: boolean
  location: string | null
  callId: string | null
  visibility: Visibility
  status: EventStatus
  source: EventSource
  externalId: string | null
  etag: string | null
  rrule: string | null
  exdates: Date[]
  recurrenceEndsAt: Date | null
  recurrenceId: string | null
  originalStart: Date | null
  /** The person, or the agent's principal id, that made it. */
  createdBy: string
  createdAt: Date
  updatedAt: Date
  /** Sync (K5/K6, sync/): the connection it is mirrored to, its id and etag there. */
  syncConnectionId?: string | null
  syncExternalId?: string | null
  syncEtag?: string | null
  syncRemoteUpdatedAt?: Date | null
  /**
   * The meeting as its provider names it (migration 0001; events read from Google / Microsoft
   * only, null otherwise): the organiser's address when someone other than the owner organised it
   * (null: the owner did), its iCalendar UID (with `#<instance start>` for one instance of a Google
   * series, whose instances share one UID), and the owner's own answer (null: they organise it).
   */
  syncOrganizer?: string | null
  syncIcalUid?: string | null
  syncOwnerRsvp?: Rsvp | null
}

/**
 * A guest: a member (memberId) or someone outside the company (email, lower case). Guests of a series
 * are the guests of all its instances. `origin` `sync`: read from the owner's connected Google /
 * Microsoft calendar (the provider invited them; Calendar never mails them), `local`: added here.
 */
export type AttendeeRow = {
  id: string
  eventId: string
  memberId: string | null
  email: string | null
  name: string | null
  role: AttendeeRole
  rsvp: Rsvp
  origin: GuestOrigin
  createdAt: Date
  updatedAt: Date
}

export type EventPatch = Partial<
  Pick<
    EventRow,
    | 'title'
    | 'notes'
    | 'startsAt'
    | 'endsAt'
    | 'timeZone'
    | 'allDay'
    | 'location'
    | 'callId'
    | 'visibility'
    | 'status'
    | 'rrule'
    | 'exdates'
    | 'recurrenceEndsAt'
    | 'etag'
  >
> & { updatedAt: Date }

/**
 * Persistence seam (the DB store in production, the in-memory one in unit
 * tests). It returns rows; who may see what of them is the service's
 * decision, never the store's caller's.
 */
export type CalendarStore = {
  /** One event and its guests, together. */
  insertEvent(row: EventRow, attendees: AttendeeRow[]): Promise<void>
  getEvent(id: string): Promise<EventRow | null>
  updateEvent(id: string, patch: EventPatch): Promise<void>
  /** Deletes its changed instances and guests with it. */
  deleteEvent(id: string): Promise<void>
  replaceAttendees(eventId: string, rows: AttendeeRow[]): Promise<void>
  attendees(eventIds: readonly string[]): Promise<AttendeeRow[]>
  /** The changed instances of a series. */
  overrides(seriesId: string): Promise<EventRow[]>
  /**
   * Events and series (no changed instances) by id after `afterId`, at most `limit`; `ownerId` set:
   * only that member's own (the interaction ledger's backfill pages through them).
   */
  scanEvents(ownerId: string | null, afterId: string | null, limit: number): Promise<EventRow[]>
  /**
   * Series (no single events, no changed instances) by id after `afterId`, at most `limit`, that
   * have not ended by `endingAfter` (no end, or their last instance ends after it): the ones whose
   * reported occurrences the ledger's daily pass carries on (meetings.ts).
   */
  scanSeries(endingAfter: Date, afterId: string | null, limit: number): Promise<EventRow[]>
  /**
   * Claims a periodic pass across processes (a lease): true when it last ran `every` ms or more
   * before `at` (or never), and records `at` as its run; false when it ran more recently.
   */
  claimPass(name: string, at: Date, every: number): Promise<boolean>
  /**
   * Everything that may put time on these members' calendars in [from, to):
   * events they own or are a member guest of (a changed instance counts
   * through its series' guests) — single events overlapping the range,
   * series that start before its end and haven't ended before its start,
   * changed instances overlapping it, and every changed instance of the
   * series returned (a moved instance must hide its original).
   */
  inRange(memberIds: readonly string[], from: Date, to: Date): Promise<EventRow[]>
  defaultVisibility(memberId: string): Promise<Visibility | null>
  setDefaultVisibility(memberId: string, visibility: Visibility, at: Date): Promise<void>
  /** Whether the member's views show ISO week numbers; null when they never chose. */
  weekNumbers(memberId: string): Promise<boolean | null>
  setWeekNumbers(memberId: string, on: boolean, at: Date): Promise<void>
  /** Whether the member's week shows all seven days; null when they never chose. */
  fullWeek(memberId: string): Promise<boolean | null>
  setFullWeek(memberId: string, on: boolean, at: Date): Promise<void>
  /** Whether the member's calendar shows colleagues' events; null when they never chose. */
  showColleagues(memberId: string): Promise<boolean | null>
  setShowColleagues(memberId: string, on: boolean, at: Date): Promise<void>
  /** The company's work days, Monday first; null when no admin chose any. */
  workDays(): Promise<Weekday[] | null>
  setWorkDays(days: readonly Weekday[], by: string, at: Date): Promise<void>
  /** Each member's reminder lead in minutes (null = no reminders); members who never chose are absent. */
  reminderMinutes(memberIds: readonly string[]): Promise<Map<string, number | null>>
  setReminderMinutes(memberId: string, minutes: number | null, at: Date): Promise<void>
  /**
   * Claims one reminder (an occurrence of an event, for one person) before it
   * is sent: true for the first claim, false when it was claimed already — so
   * no reminder goes out twice, whichever process ticks.
   */
  claimReminder(key: ReminderKey, at: Date): Promise<boolean>
  /** Gives a claim back (its push failed: the next tick tries again). */
  releaseReminder(key: ReminderKey): Promise<void>
  /** Forgets claims for occurrences that started before `before`; returns how many. */
  pruneReminders(before: Date): Promise<number>
}

/** One reminder: an event's occurrence (its start) for one member. */
export type ReminderKey = { eventId: string; occurrenceStart: Date; memberId: string }
