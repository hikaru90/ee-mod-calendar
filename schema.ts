import { sql } from 'drizzle-orm'
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core'

/**
 * Calendar's tables, owned by the module (plan/phase-module-repos.md R4).
 *
 * Where they live: core migrations 0138, 0140, 0154, 0185, 0212, 0237, 0252, 0255 and 0262 created
 * and changed them in the company schema before module schemas existed; the host adopts them into
 * mod_calendar with their data when it provisions the module (src/lib/server/module-db-adopt.ts),
 * leaving a compatibility view in the company schema for a rollback to an older core. The module
 * reaches them on its own connection (`ctx.data.db()`, search_path mod_calendar, so the names here
 * stay unqualified). Changes since are this repo's own migrations (migrations/, run by the host's
 * module migration runner after the adoption, add-only): 0001_meeting_guests.
 *
 * Foreign keys into the core, undeclared here (a module never imports a core table):
 * calendar_proposals.mailbox_id / message_id and calendar_mail_invites.mailbox_id / message_id still
 * reference Email's mailboxes / inbox_messages (ON DELETE CASCADE, 0140/0252), so a deleted mailbox or
 * mail takes its proposals and invitations along; they stay until Email offers an event to follow
 * (drizzle/next-release/calendar_adoption_contract.sql). Nothing references "user": a removed
 * member's attendee rows are anonymized by the module's `lifecycle.memberRemoved` (official.ts).
 */

/**
 * Calendar (migration 0138, plan/calendar.md K1). Company-level tables (no
 * RLS), like contacts: who sees what is decided in the calendar service
 * (modules/calendar/service.ts).
 */
export const calendarEvents = pgTable(
  'calendar_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The member whose calendar this is. */
    ownerId: text('owner_id').notNull(),
    title: text('title').notNull(),
    notes: text('notes'),
    /** UTC instants; an all-day event runs from midnight of its first day to midnight after its last (in time_zone). */
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    /** IANA zone it was made in (recurrences expand in it). */
    timeZone: text('time_zone').notNull(),
    allDay: boolean('all_day').notNull().default(false),
    location: text('location'),
    /** A Calls meeting id (K3). */
    callId: text('call_id'),
    visibility: text('visibility', { enum: ['company', 'busy', 'private'] }).notNull().default('busy'),
    status: text('status', { enum: ['confirmed', 'tentative', 'cancelled'] }).notNull().default('confirmed'),
    source: text('source', { enum: ['local', 'google', 'microsoft', 'email_proposal'] }).notNull().default('local'),
    externalId: text('external_id'),
    etag: text('etag'),
    /** RRULE (without the "RRULE:" prefix) of a series; null for a single event or an override. */
    rrule: text('rrule'),
    /** Instance starts removed from the series. */
    exdates: timestamp('exdates', { withTimezone: true }).array().notNull().default(sql`'{}'::timestamptz[]`),
    /** End of the series' last instance (null = no end): lets range reads skip finished series. */
    recurrenceEndsAt: timestamp('recurrence_ends_at', { withTimezone: true }),
    /** An override: the series it belongs to, and the instance start it replaces. */
    recurrenceId: uuid('recurrence_id').references((): AnyPgColumn => calendarEvents.id, { onDelete: 'cascade' }),
    originalStart: timestamp('original_start', { withTimezone: true }),
    /** Sync (migration 0235, K5/K6): the connection this event is mirrored to, its id/etag there, and when the provider last changed it. */
    syncConnectionId: uuid('sync_connection_id').references((): AnyPgColumn => calendarConnections.id, { onDelete: 'set null' }),
    syncExternalId: text('sync_external_id'),
    syncEtag: text('sync_etag'),
    syncRemoteUpdatedAt: timestamp('sync_remote_updated_at', { withTimezone: true }),
    /**
     * The meeting as the provider names it (module migration 0001_meeting_guests; events read from
     * Google / Microsoft only): the organiser's address when someone other than the owner organised
     * it (null: the owner), its iCalendar UID (`<UID>#<instance start>` for one instance of a Google
     * series), and the owner's own answer (null: they organise it).
     */
    syncOrganizer: text('sync_organizer'),
    syncIcalUid: text('sync_ical_uid'),
    syncOwnerRsvp: text('sync_owner_rsvp', { enum: ['needs_action', 'accepted', 'declined', 'tentative'] }),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('calendar_events_owner_start_idx').on(t.ownerId, t.startsAt),
    index('calendar_events_recurrence_idx').on(t.recurrenceId).where(sql`${t.recurrenceId} IS NOT NULL`),
    uniqueIndex('calendar_events_override_uniq').on(t.recurrenceId, t.originalStart).where(sql`${t.recurrenceId} IS NOT NULL`),
    uniqueIndex('calendar_events_external_uniq').on(t.ownerId, t.source, t.externalId).where(sql`${t.externalId} IS NOT NULL`),
    uniqueIndex('calendar_events_sync_uniq').on(t.syncConnectionId, t.syncExternalId).where(sql`${t.syncExternalId} IS NOT NULL`),
  ],
)

/** Who is invited: a member (member_id) or someone outside the company (email). */
export const calendarAttendees = pgTable(
  'calendar_attendees',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => calendarEvents.id, { onDelete: 'cascade' }),
    memberId: text('member_id'),
    /** Lower case. */
    email: text('email'),
    name: text('name'),
    role: text('role', { enum: ['required', 'optional'] }).notNull().default('required'),
    rsvp: text('rsvp', { enum: ['needs_action', 'accepted', 'declined', 'tentative'] }).notNull().default('needs_action'),
    /** `sync`: read from the owner's connected Google / Microsoft calendar, never mailed by Calendar (module migration 0001); `local`: added here. */
    origin: text('origin', { enum: ['local', 'sync'] }).notNull().default('local'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('calendar_attendees_member_uniq').on(t.eventId, t.memberId).where(sql`${t.memberId} IS NOT NULL`),
    uniqueIndex('calendar_attendees_email_uniq').on(t.eventId, t.email).where(sql`${t.email} IS NOT NULL`),
    index('calendar_attendees_member_idx').on(t.memberId).where(sql`${t.memberId} IS NOT NULL`),
  ],
)

/**
 * A member's calendar settings: what colleagues see of a new event by
 * default, whether their views show ISO week numbers (migration 0154),
 * whether their week shows all seven days instead of the company's work days
 * (migration 0252), and how many minutes before an event their phone is reminded (migration 0185;
 * null = no reminders).
 */
export const calendarPreferences = pgTable('calendar_preferences', {
  memberId: text('member_id').primaryKey(),
  defaultVisibility: text('default_visibility', { enum: ['company', 'busy', 'private'] }).notNull().default('busy'),
  showWeekNumbers: boolean('show_week_numbers').notNull().default(false),
  reminderMinutes: integer('reminder_minutes').default(10),
  fullWeek: boolean('full_week').notNull().default(false),
  /** Colleagues' events in the person's own calendar, read-only (0262). */
  showColleagues: boolean('show_colleagues').notNull().default(true),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

/** The company's calendar settings (migration 0252): one row, none = the defaults (work days Monday to Friday). */
export const calendarCompanySettings = pgTable('calendar_company_settings', {
  id: text('id').primaryKey().default('company'),
  /** RFC 5545 weekday codes, Monday first. */
  workDays: text('work_days', { enum: ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] }).array().notNull(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

/**
 * Reminders already sent (migration 0185, plan/calendar.md K3): one row per
 * event occurrence and person, claimed before the push goes out, so no
 * reminder is sent twice. Rows of occurrences long past are pruned.
 */
export const calendarRemindersSent = pgTable(
  'calendar_reminders_sent',
  {
    eventId: uuid('event_id')
      .notNull()
      .references(() => calendarEvents.id, { onDelete: 'cascade' }),
    occurrenceStart: timestamp('occurrence_start', { withTimezone: true }).notNull(),
    memberId: text('member_id').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.occurrenceStart, t.memberId] })],
)

/**
 * An appointment the gateway found agreed in a mail of a personal inbox
 * (migration 0140, plan/calendar.md §7, K7). Only the member it belongs to
 * sees it; accepting creates the event (event_id) and sends the invitation.
 */
export const calendarProposals = pgTable(
  'calendar_proposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The mailbox holder: the only one who sees, accepts, edits or dismisses it. */
    memberId: text('member_id').notNull(),
    mailboxId: uuid('mailbox_id')
      .notNull(),
    /** The mail it was found in (one proposal per mail). */
    messageId: uuid('message_id')
      .notNull(),
    state: text('state', { enum: ['open', 'accepted', 'dismissed'] }).notNull().default('open'),
    title: text('title').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    timeZone: text('time_zone').notNull(),
    location: text('location'),
    /** How to join, as the mail says it (a link, a number). */
    call: text('call'),
    /** The people outside the company it is with: `{ email, name }` (email lower case). */
    attendees: jsonb('attendees').$type<Array<{ email: string; name: string | null }>>().notNull().default([]),
    eventId: uuid('event_id').references((): AnyPgColumn => calendarEvents.id, { onDelete: 'set null' }),
    /** A real invitation (text/calendar REQUEST, migration 0252): who organises it; null = found in the mail's text. */
    organizer: jsonb('organizer').$type<{ email: string; name: string | null }>(),
    allDay: boolean('all_day').notNull().default(false),
    rrule: text('rrule'),
    /** An updated invitation whose earlier version was accepted: the event that Accept changes. */
    replacesEventId: uuid('replaces_event_id').references((): AnyPgColumn => calendarEvents.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('calendar_proposals_message_uniq').on(t.messageId),
    index('calendar_proposals_member_state_idx').on(t.memberId, t.state, t.startsAt),
  ],
)

/**
 * The invitations a member got by mail (migration 0252), one row per invitation (UID and
 * RECURRENCE-ID), however many of their mailboxes received it: its latest state. `changed_at` is
 * when it last changed in a way the member is told about; `pushed_at` when that went to their devices.
 */
export const calendarMailInvites = pgTable(
  'calendar_mail_invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memberId: text('member_id').notNull(),
    uid: text('uid').notNull(),
    /** One changed instance of a series (RECURRENCE-ID); '' = the event or the whole series. */
    recurrenceId: text('recurrence_id').notNull().default(''),
    sequence: integer('sequence').notNull(),
    kind: text('kind', { enum: ['invited', 'moved', 'cancelled'] }).notNull(),
    title: text('title').notNull(),
    organizer: jsonb('organizer').$type<{ email: string; name: string | null }>().notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    allDay: boolean('all_day').notNull(),
    /** As the invitation says it (also a rule Calendar can't expand). */
    rrule: text('rrule'),
    mailboxId: uuid('mailbox_id')
      .notNull(),
    messageId: uuid('message_id')
      .notNull(),
    proposalId: uuid('proposal_id').references(() => calendarProposals.id, { onDelete: 'set null' }),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull(),
    pushedAt: timestamp('pushed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('calendar_mail_invites_uniq').on(t.memberId, t.uid, t.recurrenceId),
    index('calendar_mail_invites_member_changed_idx').on(t.memberId, t.changedAt),
  ],
)

/**
 * Booking pages (migration 0212, Contribute 70ec4809): a member's bookable windows and slot length
 * behind a public link (/book/<slug>), and the bookings guests made there. Company-level (no RLS):
 * modules/calendar/booking.ts decides who sees what.
 */
export const calendarBookingPages = pgTable(
  'calendar_booking_pages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: text('owner_id').notNull(),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    durationMinutes: integer('duration_minutes').notNull(),
    windows: jsonb('windows').$type<Array<{ weekday: number; start: string; end: string }>>().notNull(),
    timeZone: text('time_zone').notNull(),
    horizonDays: integer('horizon_days').notNull(),
    noticeMinutes: integer('notice_minutes').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('calendar_booking_pages_slug_uniq').on(t.slug), index('calendar_booking_pages_owner_idx').on(t.ownerId)],
)

export const calendarBookings = pgTable(
  'calendar_bookings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    pageId: uuid('page_id')
      .notNull()
      .references(() => calendarBookingPages.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id').references((): AnyPgColumn => calendarEvents.id, { onDelete: 'set null' }),
    guestName: text('guest_name').notNull(),
    guestEmail: text('guest_email').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('calendar_bookings_slot_uniq').on(t.pageId, t.startsAt)],
)

/**
 * A member's connected Google / Microsoft calendar (migration 0235, plan/calendar.md K5/K6).
 * Tokens are sealed (modules/calendar/sync/seal.ts); the cursor is the provider's incremental
 * position (Google syncToken / page, Graph delta or next link) as JSON.
 */
export const calendarConnections = pgTable(
  'calendar_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    memberId: text('member_id').notNull(),
    provider: text('provider', { enum: ['google', 'microsoft'] }).notNull(),
    accountEmail: text('account_email'),
    /** Pre-host tokens only (migration 0255): connections made since keep theirs in oauth_grants. */
    refreshTokenSealed: text('refresh_token_sealed'),
    accessTokenSealed: text('access_token_sealed'),
    accessExpiresAt: timestamp('access_expires_at', { withTimezone: true }),
    syncCursor: text('sync_cursor'),
    status: text('status', { enum: ['active', 'error'] }).notNull().default('active'),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    lastError: text('last_error'),
    pushChannelId: text('push_channel_id'),
    pushChannelExpiresAt: timestamp('push_channel_expires_at', { withTimezone: true }),
    /**
     * The one full read that fills in the guests and organiser of events synced before Calendar read
     * them (module migration 0001): `pending` = start it on the next pass, `reading` = under way
     * (pulled copies are applied even when their etag is already held), null = done / not needed.
     */
    guestsResync: text('guests_resync', { enum: ['pending', 'reading'] }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('calendar_connections_member_provider_uniq').on(t.memberId, t.provider)],
)

/** An OAuth connect in flight: state → member, provider, PKCE verifier (10 minutes). */
export const calendarOauthStates = pgTable('calendar_oauth_states', {
  state: text('state').primaryKey(),
  memberId: text('member_id').notNull(),
  provider: text('provider', { enum: ['google', 'microsoft'] }).notNull(),
  codeVerifier: text('code_verifier').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
})

/** Local changes waiting to be pushed to the provider (drained by the sync pass). */
export const calendarSyncOutbox = pgTable(
  'calendar_sync_outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => calendarConnections.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id').notNull(),
    op: text('op', { enum: ['upsert', 'delete'] }).notNull(),
    externalId: text('external_id'),
    etag: text('etag'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('calendar_sync_outbox_connection_idx').on(t.connectionId, t.createdAt)],
)

/**
 * Periodic passes across processes (module migration 0001): when each last ran. A pass claims its
 * row (an update only when it last ran long enough ago), so one process runs it per period.
 */
export const calendarPasses = pgTable('calendar_passes', {
  name: text('name').primaryKey(),
  ranAt: timestamp('ran_at', { withTimezone: true }).notNull(),
})
