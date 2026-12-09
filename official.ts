// Calendar as an official module (plan/phase-module-releases.md §10, §11): built by scripts/module-build
// into modules-dist/calendar/<version>/ and loaded by the core's module host at boot. Its page
// (/m/calendar) and endpoint (/api/timeline/calendar-overlay) are routes/; its proposal card on a mail
// in Email › Inbox is the `calendar.mail-proposal` embed (embeds/). Its tables stay in the core's schema
// (src/lib/server/db/calendar.schema.ts); its approval gate and system seeding are on the manifest.
// Ports it gives the core: `calendar.mail-scan` (the inbox ingest's hook) and `calendar.reminders` (the
// job-queue tick's reminder pass), and `calendar.call-events` (Calls places a call set up in it, wish 1f63200c), and `calendar.invites` (the bell's invitations received by mail). It uses Calls' `calls.scheduler` and Email's `email.personal-mail`.
// start() provides the mail-reading job's handler to the core's job queue and the calendar-sync module tick; stop() takes them back.
import type { OfficialModuleContext } from '$lib/module-host/context'
import type { CalendarCallEvents, CalendarInvites, CalendarMailScan, CalendarReminders } from '$lib/ports/calendar'
import { CALENDAR_MAIL_PROPOSAL_JOB } from '$lib/server/job-queue/constants'
import { provideModuleJobHandler } from '$lib/server/job-queue/module-jobs'
import { provideModuleTick } from '$lib/server/job-queue/module-ticks'
import { calendarManifest } from './manifest'
import { bindCalendarOAuth } from './sync/oauth-client'
import { createCalendarTools } from './tools'

let unprovide: (() => void) | null = null
let unprovideTick: (() => void) | null = null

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
  return { 'calendar.invites': invites, 'calendar.mail-scan': mailScan, 'calendar.reminders': reminders, 'calendar.call-events': callEvents }
}

export default {
  manifest: calendarManifest,
  tools: (ctx: OfficialModuleContext) => {
    // Google / Microsoft sign-in for calendar sync goes through the host OAuth service (S5).
    bindCalendarOAuth(ctx.oauth)
    return createCalendarTools()
  },
  ports,
  start: () => {
    // Google / Microsoft calendar sync (K5/K6): a bounded pass in the background, polled every few minutes.
    unprovideTick = provideModuleTick(calendarManifest.id, async () => (await import('./sync/live')).calendarSyncTick())
    unprovide = provideModuleJobHandler(CALENDAR_MAIL_PROPOSAL_JOB, async (job) => {
      if (typeof job.userId !== 'string')
        throw new Error(`${CALENDAR_MAIL_PROPOSAL_JOB} job without its person (userId)`)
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
  },
}
