import type { ReceiveOutcome } from './invites'
import type { ScanOutcome } from './proposals'
import type { StoredMailRef } from '$lib/ports/calendar'
import { isLlmNotConfiguredError } from '$lib/server/llm/errors'

/**
 * When a mail is read for an appointment (K7), off the request path: the
 * inbox ingest tells us a row was stored; a mail in the Inbox folder of a
 * personal mailbox queues one job for its holder (deduped per mail); a mail
 * with a calendar part queues one for everyone who reads the mailbox, shared
 * ones included (./invites.ts). The job queue runs it later: the invitation
 * first, and only without one the mail's text. Both ends do nothing while the Calendar plugin is
 * switched off (owner, 2026-11-12: off means off — no background work).
 */

export const CALENDAR_MAIL_PROPOSAL_JOB = 'calendar_mail_proposal' as const
export const SCAN_WORK = 'reading received mail for appointments'


export type { StoredMailRef }

export type QueueDeps = {
  /** Who reads a mailbox (asked only for a mail with a calendar part). */
  readers: (mailboxId: string) => Promise<string[]>
  pluginOn: (pluginId: string, work: string) => Promise<boolean>
  enqueue: (job: { userId: string; dedupeKey: string; payload: { messageId: string; calendarPart: boolean } }) => Promise<void>
}

/** Whose appointment reading a stored mail is: the holder of a personal mailbox, for mail in its Inbox (not spam, not sent). */
export function scanHolder(mail: StoredMailRef): string | null {
  if (mail.mailbox.kind !== 'personal' || mail.mailbox.ownerUserId === null) return null
  return mail.folder === 'inbox' ? mail.mailbox.ownerUserId : null
}

export async function queueScan(d: QueueDeps, mail: StoredMailRef): Promise<boolean> {
  const holder = scanHolder(mail)
  const invitation = mail.calendarPart && mail.folder === 'inbox'
  if (holder === null && !invitation) return false
  if (!(await d.pluginOn('calendar', SCAN_WORK))) return false
  const people = new Set([...(holder === null ? [] : [holder]), ...(invitation ? await d.readers(mail.mailbox.id) : [])])
  for (const userId of people)
    await d.enqueue({ userId, dedupeKey: `calendar-proposal:${mail.messageId}`, payload: { messageId: mail.messageId, calendarPart: mail.calendarPart } })
  return people.size > 0
}

export type JobDeps = {
  /** The mail's invitation, for this person; 'none' when it carries none. */
  invitation: (job: { userId: string; messageId: string }) => Promise<ReceiveOutcome>
  pluginOn: (pluginId: string, work: string) => Promise<boolean>
  scan: (job: { userId: string; messageId: string }) => Promise<ScanOutcome>
  log: (line: string, fields: Record<string, string>) => void
}

export type JobOutcome = ScanOutcome | Exclude<ReceiveOutcome, 'none'> | 'plugin_off' | 'no_provider'

/**
 * One queued reading. A malformed payload fails loud. No company AI provider
 * is not retried: the job completes with one log line (the reading needs the
 * provider; nothing else is lost). Anything else throws, so the queue retries.
 */
export async function runScanJob(d: JobDeps, job: { userId: string; payload: Record<string, unknown> }): Promise<JobOutcome> {
  const messageId = job.payload.messageId
  if (typeof messageId !== 'string' || messageId === '') throw new Error('calendar_mail_proposal job without a messageId')
  if (!(await d.pluginOn('calendar', SCAN_WORK))) return 'plugin_off'
  if (job.payload.calendarPart === true) {
    const told = await d.invitation({ userId: job.userId, messageId })
    if (told !== 'none') return told
  }
  try {
    return await d.scan({ userId: job.userId, messageId })
  } catch (err) {
    if (isLlmNotConfiguredError(err)) {
      d.log('[calendar] no company AI provider: a received mail was not read for appointments', { messageId })
      return 'no_provider'
    }
    throw err
  }
}
