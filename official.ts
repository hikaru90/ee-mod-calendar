// Calendar as an official module (plan/phase-module-releases.md §10, §11; on the SDK:
// plan/phase-module-repos.md): built by scripts/module-build into modules-dist/calendar/<version>/ and
// loaded by the core's module host at boot. Its page (/m/calendar) and endpoints are routes/; its
// proposal card on a mail in Email › Inbox is the `calendar.mail-proposal` embed (embeds/). They reach
// the module's context through context.ts, which tools(ctx) binds when the host loads the module. Its
// tables live in its own schema mod_calendar (schema.ts; adopted from the company schema by the host);
// its approval gate and system seeding are on the manifest.
// Ports it gives the core (published/ports.ts): `calendar.mail-scan` (the inbox ingest's hook),
// `calendar.reminders` (the job-queue tick's reminder pass), `calendar.call-events` (Calls places a
// call set up in it, wish 1f63200c), `calendar.invites` (the bell's invitations received by mail) and
// `calendar.booking-pages` (the security check's public booking pages). It uses Calls'
// `calls.scheduler` and Email's `email.personal-mail`.
// start() provides the mail-reading job's handler to the core's job queue, the calendar-sync module
// tick (with the interaction ledger's daily pass after it: repeating meetings carried on a year
// ahead) and its part of interactions.backfill (meetings to the core's interaction ledger,
// meetings.ts, guests and organisers read from connected calendars included); stop() takes them back.
import {
  defineOfficialModule,
  directoryOf,
  hubServices,
  interactionsOf,
  jobsOf,
  oauthKeptOf,
  type CalendarBookingPages,
  type CalendarCallEvents,
  type CalendarInvites,
  type CalendarMailScan,
  type CalendarReminders,
  type OfficialModuleContext,
} from 'eigen-sdk/official'
import { bindCalendarContext } from './context'
import { calendarManifest } from './manifest'
import { CALENDAR_MAIL_PROPOSAL_JOB } from './mail-scan'
import { bindCalendarOAuth } from './sync/oauth-client'
import { createCalendarTools } from './tools'

let unprovide: (() => void) | null = null
let unprovideTick: (() => void) | null = null
let unprovideBackfill: (() => void) | null = null

function ports(): Record<string, unknown> {
  const mailScan: CalendarMailScan = {
    queue: async (mail) => (await import('./mail-live')).queueAppointmentScan(mail),
  }
  const reminders: CalendarReminders = {
    sendDue: async (now) => (await import('./reminders-live')).sendCalendarReminders(now),
  }
  const callEvents: CalendarCallEvents = {
    place: async (userId, event) => (await import('./call-events-live')).placeCallInCalendar(userId, event),
  }
  const invites: CalendarInvites = {
    itemsFor: async (userId) => {
      const [{ inviteItems }, { inviteDeps }] = await Promise.all([import('./invites'), import('./mail-live')])
      return inviteItems(await inviteDeps(), userId)
    },
  }
  const bookingPages: CalendarBookingPages = {
    active: async () => (await import('./live')).activeBookingPages(),
  }
  return {
    'calendar.invites': invites,
    'calendar.mail-scan': mailScan,
    'calendar.reminders': reminders,
    'calendar.call-events': callEvents,
    'calendar.booking-pages': bookingPages,
  }
}

export default defineOfficialModule({
  manifest: calendarManifest,
  tools: (ctx: OfficialModuleContext) => {
    bindCalendarContext(ctx)
    // Google / Microsoft sign-in for calendar sync goes through the host OAuth service (S5), on
    // calendar's own callback URLs (registered at the providers).
    bindCalendarOAuth(oauthKeptOf(ctx))
    return createCalendarTools()
  },
  ports,
  start: (ctx: OfficialModuleContext) => {
    // Google / Microsoft calendar sync (K5/K6): a bounded pass in the background, polled every few minutes.
    unprovideTick = hubServices(ctx).background.provideTick(async () => (await import('./sync/live')).calendarSyncTick())
    // The interaction ledger (meetings.ts): interactions.backfill reports every meeting already in a calendar.
    unprovideBackfill = interactionsOf(ctx).provideBackfill(async (scope) => (await import('./meetings-live')).calendarInteractionsBackfill(scope))
    unprovide = jobsOf(ctx).provideHandler(CALENDAR_MAIL_PROPOSAL_JOB, async (job) => {
      if (typeof job.userId !== 'string') throw new Error(`${CALENDAR_MAIL_PROPOSAL_JOB} job without its person (userId)`)
      await (await import('./mail-live')).processCalendarMailProposalJob({
        userId: job.userId,
        payload: job.payload,
      })
    })
  },
  stop: () => {
    unprovide?.()
    unprovide = null
    unprovideTick?.()
    unprovideTick = null
    unprovideBackfill?.()
    unprovideBackfill = null
  },
  lifecycle: {
    // A member left: their attendee rows on colleagues' events keep the slot but no longer name them
    // ("Former member", no address), as the core's GDPR scrub did before calendar's tables were its own
    // (wish f3bd0f54). Their own events stay with the company, as before (nothing cascaded from "user").
    // A failure throws and blocks the removal (SDK).
    memberRemoved: async (ctx: OfficialModuleContext, { memberId }) => {
      const { forgetCalendarMember } = await import('./db-store')
      const { calendarDb } = await import('./db')
      await forgetCalendarMember(calendarDb(ctx), memberId, directoryOf(ctx).formerMemberLabel())
    },
  },
})
