import type { StoredMailRef } from './mail-scan'
import type { ProposalDeps, ProposalMail } from './proposals'
import { getPort } from '$lib/module-host/ports'
import type { PersonalMail } from '$lib/ports/email'

/**
 * The wiring between Calendar and Email for appointments from mail (K7) and their invitation
 * (K4): the proposals table over the app pool, Email's `email.personal-mail` port for the
 * holder's own mail and for sending from their mailbox (plan/phase-module-releases.md §11,
 * looked up at call time), the job queue for the reading.
 */

let depsPromise: Promise<ProposalDeps> | null = null

const personalMail = () => getPort<PersonalMail>('email.personal-mail')

const liveMail: ProposalMail = {
  async personalMail(userId, messageId) {
    return (await personalMail()).personalMail(userId, messageId)
  },
  /** The mail side's refusals become InvitationNotSent; anything else stays a real failure. */
  async sendInvitation(userId, mail) {
    const out = await (await personalMail()).sendInvitation(userId, mail)
    if (!out.sent) {
      const { InvitationNotSent } = await import('./proposals')
      throw new InvitationNotSent(out.reason)
    }
  },
}

export function proposalDeps(): Promise<ProposalDeps> {
  depsPromise ??= (async (): Promise<ProposalDeps> => {
    const { appSql, createScopedDrizzle } = await import('$lib/server/db')
    const { calendarDeps } = await import('./live')
    const { dbProposalStore } = await import('./proposal-db-store')
    return { calendar: await calendarDeps(), proposals: dbProposalStore(createScopedDrizzle(appSql)), mail: liveMail }
  })().catch((err) => {
    depsPromise = null
    throw err
  })
  return depsPromise
}

/** The inbox ingest's hook (the `calendar.mail-scan` port): queue the appointment reading of a mail stored in a personal Inbox. */
export async function queueAppointmentScan(mail: StoredMailRef): Promise<boolean> {
  const { queueScan, CALENDAR_MAIL_PROPOSAL_JOB } = await import('./mail-scan')
  const { pluginOn } = await import('$lib/server/plugins/background')
  const { enqueueUserJob } = await import('$lib/server/job-queue/enqueue')
  return queueScan(
    {
      pluginOn: (id, work) => pluginOn(id, work),
      enqueue: async (job) => {
        await enqueueUserJob({ userId: job.userId, jobType: CALENDAR_MAIL_PROPOSAL_JOB, runAfter: new Date(), dedupeKey: job.dedupeKey, payload: job.payload })
      },
    },
    mail,
  )
}

/** The job queue's handler for calendar_mail_proposal (provided to the core's queue by official.ts start()). */
export async function processCalendarMailProposalJob(job: { userId: string; payload: Record<string, unknown> }): Promise<void> {
  const { runScanJob } = await import('./mail-scan')
  const { scanMail } = await import('./proposals')
  const { liveAppointmentChat } = await import('./mail-extract')
  const { timeZoneFor } = await import('./live')
  const { pluginOn } = await import('$lib/server/plugins/background')
  const deps = await proposalDeps()
  const outcome = await runScanJob(
    {
      pluginOn: (id, work) => pluginOn(id, work),
      scan: (j) => scanMail({ ...deps, chat: liveAppointmentChat, timeZoneFor }, j),
      log: (line, fields) => console.info(line, fields),
    },
    job,
  )
  if (outcome === 'filed') console.info('[calendar] appointment proposal filed', { messageId: String(job.payload.messageId) })
}
