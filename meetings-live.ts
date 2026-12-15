import type { InteractionsBackfill } from 'eigen-sdk/official'
import { directoryOf, interactionsOf } from 'eigen-sdk/official'
import { calendarContext } from './context'
import { calendarDb } from './db'
import { dbCalendarStore } from './db-store'
import { dbInviteStore } from './invite-db-store'
import { invitationOfEvent, meetingHorizonPass, meetingReporter, type MeetingReporter } from './meetings'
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

/** How often a process asks for the daily pass's claim (the claim decides; this only spares the database a query per tick). */
const HORIZON_CHECK_EVERY_MS = 60 * 60_000

let nextHorizonCheck = 0

/**
 * The ledger's daily pass on the module tick (after the sync pass, sync/live.ts): at most one claim
 * query per hour per process, and one run per day across processes (meetingHorizonPass).
 */
export async function meetingHorizonTick(now: Date = new Date()): Promise<void> {
  if (now.getTime() < nextHorizonCheck) return
  nextHorizonCheck = now.getTime() + HORIZON_CHECK_EVERY_MS
  const ran = await meetingHorizonPass({ store: dbCalendarStore(calendarDb(calendarContext())), reporter: liveMeetingReporter(), now })
  if (ran && ran.reported > 0) console.info('[calendar] interaction ledger: repeating meetings carried on a year ahead', ran)
}
