import type { InteractionsBackfill } from 'eigen-sdk/official'
import { directoryOf, interactionsOf } from 'eigen-sdk/official'
import { calendarContext } from './context'
import { calendarDb } from './db'
import { dbCalendarStore } from './db-store'
import { dbInviteStore } from './invite-db-store'
import { invitationOfEvent, meetingReporter, type MeetingReporter } from './meetings'
import { dbProposalStore } from './proposal-db-store'

/**
 * Live wiring of Calendar's reports to the core's interaction ledger (meetings.ts): the calendar,
 * proposal and invitation tables on the module's own connection (read unwrapped: reading reports
 * nothing), the members from the directory (their addresses), and the ledger bound to module
 * `calendar` through the SDK (interactionsOf fails loud when the host injected none). Imported lazily.
 */

let reporter: MeetingReporter | null = null

/** The process's meeting reporter. */
export function liveMeetingReporter(): MeetingReporter {
  if (reporter) return reporter
  const ctx = calendarContext()
  const db = calendarDb(ctx)
  const proposals = dbProposalStore(db)
  const invites = dbInviteStore(db)
  reporter = meetingReporter({
    store: dbCalendarStore(db),
    members: () => directoryOf(ctx).members(),
    invitationOf: (event) => invitationOfEvent({ proposals, invites }, event),
    ledger: interactionsOf(ctx),
  })
  return reporter
}

/** Calendar's part of interactions.backfill (provided to the core by official.ts start()). */
export const calendarInteractionsBackfill: InteractionsBackfill = (scope) => liveMeetingReporter().backfill(scope)
