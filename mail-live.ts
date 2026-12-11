import type { InviteDeps, InvitePush } from './invites'
import type { StoredMailRef } from './mail-scan'
import type { ProposalDeps, ProposalMail } from './proposals'
import { jobsOf, type PersonalMail } from 'eigen-sdk/official'
import { calendarContext } from './context'
import { calendarDb } from './db'
import { CALENDAR_MODULE_ID, calendarManifest } from './manifest'

/**
 * The wiring between Calendar and Email for appointments from mail (K7) and their invitation
 * (K4): the proposals table on the module's own connection, Email's `email.personal-mail` port for
 * the holder's own mail and for sending from their mailbox (plan/phase-module-releases.md §11,
 * looked up at call time), the core's per-person job queue for the reading (ctx.jobs).
 */

let depsPromise: Promise<ProposalDeps> | null = null

const personalMail = () => calendarContext().ports.get<PersonalMail>('email.personal-mail')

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
    const { calendarDeps } = await import('./live')
    const { dbProposalStore } = await import('./proposal-db-store')
    const { dbInviteStore } = await import('./invite-db-store')
    const db = calendarDb(calendarContext())
    return { calendar: await calendarDeps(), proposals: dbProposalStore(db), mail: liveMail, invites: dbInviteStore(db) }
  })().catch((err) => {
    depsPromise = null
    throw err
  })
  return depsPromise
}

/** Invitations by mail (./invites.ts): the proposals' deps, the invitations table, Email's port, and each person's language and zone. */
export async function inviteDeps(): Promise<InviteDeps> {
  const { calendar, proposals } = await proposalDeps()
  const { dbInviteStore } = await import('./invite-db-store')
  const { readerOf } = await import('./reminders-live')
  return {
    calendar,
    proposals,
    invites: dbInviteStore(calendarDb(calendarContext())),
    readerOf,
    mail: {
      invitationMail: async (userId, messageId) => (await personalMail()).invitationMail(userId, messageId),
      calendarParts: async (userId, messageId) => (await personalMail()).calendarParts(userId, messageId),
    },
  }
}

/** To the person's devices with notifications on; none is fine (the bell has it), a failed delivery throws. */
const pushInvite: InvitePush = async (memberId, payload) => {
  await calendarContext().push.toPerson(memberId, payload)
}

/**
 * Whether background work of Calendar may run now (switched on); a skipped run writes one log line
 * naming the plugin and the work, as the core's background check does for every plugin.
 */
export async function calendarOn(work: string): Promise<boolean> {
  if (await calendarContext().activations.get(CALENDAR_MODULE_ID)) return true
  console.info(`[plugins] ${calendarManifest.name} is switched off: skipped ${work}`)
  return false
}

/** The inbox ingest's hook (the `calendar.mail-scan` port): queue the appointment reading of a mail stored in a personal Inbox. */
export async function queueAppointmentScan(mail: StoredMailRef): Promise<boolean> {
  const { queueScan, CALENDAR_MAIL_PROPOSAL_JOB } = await import('./mail-scan')
  const jobs = jobsOf(calendarContext())
  return queueScan(
    {
      pluginOn: (_id, work) => calendarOn(work),
      readers: async (mailboxId) => (await personalMail()).readers(mailboxId),
      enqueue: async (job) => {
        await jobs.enqueue({ userId: job.userId, jobType: CALENDAR_MAIL_PROPOSAL_JOB, runAfter: new Date(), dedupeKey: job.dedupeKey, payload: job.payload })
      },
    },
    mail,
  )
}

/** The job queue's handler for calendar_mail_proposal (provided to the core's queue by official.ts start()). */
export async function processCalendarMailProposalJob(job: { userId: string; payload: Record<string, unknown> }): Promise<void> {
  const { runScanJob } = await import('./mail-scan')
  const { scanMail } = await import('./proposals')
  const { receiveInvitation } = await import('./invites')
  const { liveAppointmentChat } = await import('./mail-extract')
  const { timeZoneFor } = await import('./live')
  const deps = await proposalDeps()
  const outcome = await runScanJob(
    {
      pluginOn: (_id, work) => calendarOn(work),
      invitation: async (j) => receiveInvitation({ ...(await inviteDeps()), push: pushInvite, log: (line, fields) => console.error(line, fields) }, j),
      scan: (j) => scanMail({ ...deps, chat: liveAppointmentChat, timeZoneFor }, j),
      log: (line, fields) => console.info(line, fields),
    },
    job,
  )
  if (outcome === 'filed') console.info('[calendar] appointment proposal filed', { messageId: String(job.payload.messageId) })
}
