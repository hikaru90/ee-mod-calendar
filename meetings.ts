import type { InviteStore } from './invite-store'
import type { ProposalStore } from './proposal-store'
import type { CalendarMember } from './service'
import type { AttendeeRow, CalendarStore, EventPatch, EventRow } from './store'
import type { SyncEventPatch, SyncStore } from './sync/store'
import { normalizeInteractionAddress, type InteractionReport, type InteractionsBackfill, type ModuleInteractions } from 'eigen-sdk/official'
import { occurrences } from './service'

/**
 * Calendar reports its meetings to the core's interaction ledger (plan/phase-crm.md §3.1, C0;
 * eigen-sdk/official/interactions.ts): who met whom and when, so the CRM shows the last and next
 * meeting and how close a relationship is. Metadata only: a report carries addresses, the time, the
 * calendar and its owner — never a title, notes or a place.
 *
 * - **A meeting:** `sourceKind`/`direction` `meeting`, the organiser `from`, every guest `guest`,
 *   `occurredAt` its start (a future one is the "next meeting"), `memberUserId` the calendar's owner,
 *   `via` the owner's address (their calendar's).
 * - **The organiser:** the owner, for an event made here (the app, a tool, a booking, a call); the
 *   invitation's organiser for one accepted from an invitation by mail; the provider's organiser for
 *   one read from a connected Google / Microsoft calendar (sync/). When someone else organises it,
 *   the owner is a guest.
 * - **The guests:** the event's guests (added here, or read from the provider: rooms and the owner's
 *   own entry are never read as guests, sync/providers.ts), without those who declined.
 * - **The exchange:** the meeting's UID, so each member's copy of one meeting counts once: an
 *   invitation's UID; for an event read from a provider, the provider's iCalendar UID (Google's
 *   instances of a series `<UID>#<instance start>`); else the event's own id (the UID its
 *   invitations carry is made from it).
 * - **Repeating events:** one interaction per occurrence (sourceId `<series id>/<instance start>`,
 *   exchange `<uid>#<instance start>`), from the series' start to MEETING_HORIZON_DAYS ahead; a
 *   changed instance replaces its occurrence under the same id. The horizon moves on with every
 *   change of the series, every interactions.backfill run, and a daily pass (meetingHorizonPass)
 *   that reports the occurrences a still-running series' year ahead has reached since.
 *   (A provider's repeating meeting arrives as its occurrences, each a plain event.)
 * - **Nothing to report:** an event with no one but its owner, a guest who declined, a cancelled
 *   event or instance, an invitation its organiser cancelled, a provider's meeting the owner
 *   declined. What was reported before is withdrawn (a deleted event, a removed instance, a
 *   cancellation, the last guest gone).
 * - An address that is no address identifies no one and is left out; so is a former member.
 */

export const CALENDAR_LEDGER_MODULE = 'calendar'

/** How far ahead a repeating event's occurrences are reported. */
export const MEETING_HORIZON_DAYS = 365

/** Reports and withdrawals per call to the ledger (and the backfill's page size). */
export const MEETING_LEDGER_BATCH = 500

const DAY_MS = 86_400_000

/** The invitation by mail an event was accepted from (./invites.ts), as the ledger needs it. */
export type MeetingInvitation = {
  uid: string
  /** One instance of a series the invitation is for (RECURRENCE-ID); '' = the event or the whole series. */
  recurrenceId: string
  organizer: string
  cancelled: boolean
}

/**
 * The invitation an event accepted from one was made or moved by (the newest proposal of the event
 * that came from an invitation, then the one it was made from: its mail is the event's
 * `externalId`, and while the event is being made the proposal does not name it yet); null for an
 * appointment read from a mail's words.
 */
export async function invitationOfEvent(
  d: { proposals: Pick<ProposalStore, 'forEvent' | 'forMessage'>; invites: Pick<InviteStore, 'forProposal'> },
  event: EventRow,
): Promise<MeetingInvitation | null> {
  const proposals = await d.proposals.forEvent(event.id)
  const first = event.externalId === null ? null : await d.proposals.forMessage(event.externalId)
  if (first && !proposals.some((p) => p.id === first.id)) proposals.push(first)
  for (const p of proposals) {
    const invite = await d.invites.forProposal(p.id)
    if (invite) return { uid: invite.uid, recurrenceId: invite.recurrenceId, organizer: invite.organizer.email, cancelled: invite.kind === 'cancelled' }
  }
  return null
}

/** An event as the ledger reads it: the event or series, its changed instances and its guests. */
export type MeetingSource = {
  root: EventRow
  overrides: readonly EventRow[]
  attendees: readonly AttendeeRow[]
  invitation: MeetingInvitation | null
}

const iso = (d: Date) => d.toISOString()

/** An event read from a connected Google / Microsoft calendar. */
const pulled = (e: EventRow) => e.source === 'google' || e.source === 'microsoft'

/** Whether an event can be a meeting at all before its guests are read: an invitation, or someone else organises it. */
const othersBeyondGuests = (e: EventRow) => e.source === 'email_proposal' || (e.syncOrganizer ?? null) !== null

/** The window a series is read in: everything up to the horizon. */
const windowAt = (now: Date) => ({ from: new Date(0), to: new Date(now.getTime() + MEETING_HORIZON_DAYS * DAY_MS) })

type Slot = { sourceId: string; key: string | null; start: Date; cancelled: boolean }

/** Every occurrence the event puts on the calendar (cancelled ones too): the ids the ledger may hold for it. */
function slotsOf(root: EventRow, overrides: readonly EventRow[], now: Date): Slot[] {
  if (root.recurrenceId !== null) throw new Error(`calendar event ${root.id} is a changed instance, not an event or series`)
  if (root.rrule === null) return [{ sourceId: root.id, key: null, start: root.startsAt, cancelled: root.status === 'cancelled' }]
  return occurrences([root, ...overrides], windowAt(now)).map((o) => {
    const key = iso(o.occurrenceStart!)
    return { sourceId: `${root.id}/${key}`, key, start: o.start, cancelled: o.row.status === 'cancelled' }
  })
}

/** The source ids the ledger may hold for this event (reported or not): what a change or a delete withdraws. */
export function meetingSourceIds(root: EventRow, overrides: readonly EventRow[], now: Date): string[] {
  return slotsOf(root, overrides, now).map((s) => s.sourceId)
}

/** The ledger's reports of one event (one per occurrence); [] when there is nothing to report. */
export function meetingReports(source: MeetingSource, members: ReadonlyMap<string, CalendarMember>, now: Date): InteractionReport[] {
  const { root, attendees, invitation } = source
  if (invitation?.cancelled) return []
  // The owner declined the provider's meeting: they did not meet.
  if (pulled(root) && root.syncOwnerRsvp === 'declined') return []
  const owner = members.get(root.ownerId)
  const ownerAddress = owner ? normalizeInteractionAddress(owner.email) : null
  const organizer = invitation
    ? normalizeInteractionAddress(invitation.organizer)
    : root.syncOrganizer
      ? normalizeInteractionAddress(root.syncOrganizer)
      : ownerAddress
  const guests: string[] = []
  const addGuest = (address: string | null) => {
    if (address !== null && address !== organizer && !guests.includes(address)) guests.push(address)
  }
  // Accepting an invitation, or a provider's meeting someone else organises, makes the owner one of its guests.
  if (invitation || root.syncOrganizer) addGuest(ownerAddress)
  for (const a of attendees) {
    if (a.rsvp === 'declined') continue
    if (a.memberId !== null) {
      const member = members.get(a.memberId)
      addGuest(member ? normalizeInteractionAddress(member.email) : null)
    } else if (a.email !== null) addGuest(normalizeInteractionAddress(a.email))
  }
  const participants: InteractionReport['participants'] = [
    ...(organizer !== null ? [{ address: organizer, role: 'from' as const }] : []),
    ...guests.map((address) => ({ address, role: 'guest' as const })),
  ]
  if (!participants.some((p) => p.address !== ownerAddress)) return []
  const uid = invitation
    ? invitation.recurrenceId === ''
      ? invitation.uid
      : `${invitation.uid}#${invitation.recurrenceId}`
    : pulled(root) && root.syncIcalUid
      ? root.syncIcalUid
      : root.id
  return slotsOf(root, source.overrides, now)
    .filter((s) => !s.cancelled)
    .map((s) => ({
      sourceKind: 'meeting' as const,
      sourceId: s.sourceId,
      occurredAt: s.start,
      direction: 'meeting' as const,
      memberUserId: root.ownerId,
      via: ownerAddress,
      exchangeId: s.key === null ? uid : `${uid}#${s.key}`,
      participants: participants.map((p) => ({ ...p })),
    }))
}

/** The ledger as Calendar reports to it (interactionsOf(ctx), bound to module `calendar`). */
export type MeetingLedger = Pick<ModuleInteractions, 'report' | 'withdraw' | 'isOptedOut'>

export type MeetingReporterDeps = {
  store: Pick<CalendarStore, 'getEvent' | 'attendees' | 'overrides' | 'scanEvents' | 'scanSeries'>
  members: () => Promise<CalendarMember[]>
  /** The invitation by mail an event accepted from one was made or moved by; null for any other. */
  invitationOf: (event: EventRow) => Promise<MeetingInvitation | null>
  ledger: MeetingLedger
  now?: () => Date
}

export type MeetingReporter = {
  /** The ids the ledger may hold for the event (or the series of a changed instance) as it is now; [] when it is gone. */
  sourceIds(eventId: string): Promise<string[]>
  /**
   * Reports the event (or the series of a changed instance) as it is now, and withdraws every id of
   * `before` (its ids taken before a change; left out: its ids as they are now) it no longer reports.
   */
  refresh(eventId: string, before?: readonly string[]): Promise<{ reported: number; withdrawn: number }>
  /** Withdraws these ids (the event is gone). */
  withdraw(ids: readonly string[]): Promise<void>
  /** Every event once (`memberUserId` set: only that member's own calendar); counts by kind. */
  backfill: InteractionsBackfill
  /**
   * Carries every repeating meeting still running on to the horizon: reports its occurrences from
   * now on (those the year ahead reached since it was last reported are among them; reporting the
   * others again changes nothing). Flagged as history: a meeting a year away wakes no one.
   */
  carryOn(): Promise<{ series: number; reported: number }>
}

const inBatches = async <T>(list: readonly T[], run: (batch: T[]) => Promise<unknown>) => {
  for (let i = 0; i < list.length; i += MEETING_LEDGER_BATCH) await run(list.slice(i, i + MEETING_LEDGER_BATCH))
}

export function meetingReporter(deps: MeetingReporterDeps): MeetingReporter {
  const nowOf = () => (deps.now ? deps.now() : new Date())
  const membersById = async () => new Map((await deps.members()).map((m) => [m.id, m]))

  /** The event or series behind an id (a changed instance's series); null when it is gone. */
  async function rootOf(eventId: string): Promise<EventRow | null> {
    const row = await deps.store.getEvent(eventId)
    if (!row || row.recurrenceId === null) return row
    return deps.store.getEvent(row.recurrenceId)
  }

  async function sourceOf(root: EventRow, attendees?: readonly AttendeeRow[]): Promise<MeetingSource> {
    const [overrides, guests, invitation] = await Promise.all([
      root.rrule === null ? Promise.resolve([]) : deps.store.overrides(root.id),
      attendees ?? deps.store.attendees([root.id]),
      root.source === 'email_proposal' ? deps.invitationOf(root) : Promise.resolve(null),
    ])
    return { root, overrides, attendees: guests, invitation }
  }

  const withdraw = (ids: readonly string[]) => inBatches(ids, (batch) => deps.ledger.withdraw(batch))

  return {
    async sourceIds(eventId) {
      const root = await rootOf(eventId)
      if (!root) return []
      return meetingSourceIds(root, root.rrule === null ? [] : await deps.store.overrides(root.id), nowOf())
    },
    async refresh(eventId, before) {
      const now = nowOf()
      const root = await rootOf(eventId)
      if (!root) {
        const gone = before ?? []
        await withdraw(gone)
        return { reported: 0, withdrawn: gone.length }
      }
      const source = await sourceOf(root)
      // No guest, no invitation, no one else organising: no one but the owner, so the directory is not read.
      const reports: InteractionReport[] =
        source.attendees.length === 0 && source.invitation === null && (root.syncOrganizer ?? null) === null
          ? []
          : meetingReports(source, await membersById(), now)
      const kept = new Set(reports.map((r) => r.sourceId))
      const gone = [...new Set(before ?? meetingSourceIds(root, source.overrides, now))].filter((id) => !kept.has(id))
      await inBatches(reports, (batch) => deps.ledger.report(batch))
      await withdraw(gone)
      return { reported: reports.length, withdrawn: gone.length }
    },
    withdraw,
    async backfill({ memberUserId }) {
      const now = nowOf()
      const members = await membersById()
      const optedOut = new Map<string, boolean>()
      const keptOut = async (ownerId: string) => {
        if (!optedOut.has(ownerId)) optedOut.set(ownerId, await deps.ledger.isOptedOut(ownerId))
        return optedOut.get(ownerId)!
      }
      let reported = 0
      let pending: InteractionReport[] = []
      const flush = async () => {
        await inBatches(pending, (batch) => deps.ledger.report(batch, { backfill: true }))
        reported += pending.length
        pending = []
      }
      for (let after: string | null = null; ; ) {
        const page = await deps.store.scanEvents(memberUserId, after, MEETING_LEDGER_BATCH)
        if (page.length === 0) break
        const guests = await deps.store.attendees(page.map((e) => e.id))
        for (const root of page) {
          // A member who keeps their calendar out: nothing of it would be stored, so it is not read.
          if (await keptOut(root.ownerId)) continue
          const own = guests.filter((g) => g.eventId === root.id)
          // No guest, no invitation, no one else organising: no one but the owner.
          if (own.length === 0 && !othersBeyondGuests(root)) continue
          const source = await sourceOf(root, own)
          pending.push(...meetingReports(source, members, now))
          if (pending.length >= MEETING_LEDGER_BATCH) await flush()
        }
        after = page.at(-1)!.id
        if (page.length < MEETING_LEDGER_BATCH) break
      }
      await flush()
      return { meeting: reported }
    },
    async carryOn() {
      const now = nowOf()
      let members: Map<string, CalendarMember> | null = null
      const optedOut = new Map<string, boolean>()
      const keptOut = async (ownerId: string) => {
        if (!optedOut.has(ownerId)) optedOut.set(ownerId, await deps.ledger.isOptedOut(ownerId))
        return optedOut.get(ownerId)!
      }
      let series = 0
      let reported = 0
      let pending: InteractionReport[] = []
      const flush = async () => {
        await inBatches(pending, (batch) => deps.ledger.report(batch, { backfill: true }))
        reported += pending.length
        pending = []
      }
      for (let after: string | null = null; ; ) {
        // Series that still run after now: only they have occurrences the year ahead reaches.
        const page = await deps.store.scanSeries(now, after, MEETING_LEDGER_BATCH)
        if (page.length === 0) break
        const guests = await deps.store.attendees(page.map((e) => e.id))
        for (const root of page) {
          const own = guests.filter((g) => g.eventId === root.id)
          if (own.length === 0 && !othersBeyondGuests(root)) continue
          if (await keptOut(root.ownerId)) continue
          members ??= await membersById()
          const ahead = meetingReports(await sourceOf(root, own), members, now).filter((r) => r.occurredAt.getTime() >= now.getTime())
          if (ahead.length === 0) continue
          series++
          pending.push(...ahead)
          if (pending.length >= MEETING_LEDGER_BATCH) await flush()
        }
        after = page.at(-1)!.id
        if (page.length < MEETING_LEDGER_BATCH) break
      }
      await flush()
      return { series, reported }
    },
  }
}

/** The ledger's daily pass (meetingHorizonPass): its name in calendar_passes and how often it runs. */
export const MEETING_HORIZON_PASS = 'meetings.horizon'
export const MEETING_HORIZON_PASS_EVERY_MS = DAY_MS

/**
 * The daily pass that keeps every running series' report window a year ahead without an edit
 * (after the sync pass on the module tick, sync/live.ts): claimed in calendar_passes first (a lease
 * across processes: one run per day, however many processes tick), then carryOn. Null when another
 * run had it within the day.
 */
export async function meetingHorizonPass(d: {
  store: Pick<CalendarStore, 'claimPass'>
  reporter: Pick<MeetingReporter, 'carryOn'>
  now: Date
}): Promise<{ series: number; reported: number } | null> {
  if (!(await d.store.claimPass(MEETING_HORIZON_PASS, d.now, MEETING_HORIZON_PASS_EVERY_MS))) return null
  return d.reporter.carryOn()
}

// ── reporting stores ──────────────────────────────────────────────────────────

export type LedgerLog = (message: string, fields: Record<string, unknown>) => void

const defaultLog: LedgerLog = (message, fields) => console.error(message, fields)

/**
 * The event fields a report depends on (time, status, repetition; for a provider's meeting its
 * organiser, UID and the owner's answer); a change of anything else reports nothing.
 */
const REPORT_FIELDS = ['startsAt', 'endsAt', 'timeZone', 'allDay', 'status', 'rrule', 'exdates', 'syncOrganizer', 'syncIcalUid', 'syncOwnerRsvp'] as const

const touchesReport = (patch: EventPatch | SyncEventPatch) => REPORT_FIELDS.some((f) => f in patch && (patch as Record<string, unknown>)[f] !== undefined)

/**
 * A ledger failure never undoes the event: it is logged loudly with ids (never addresses or titles)
 * and interactions.backfill repairs the gap.
 */
function guard(reporter: Pick<MeetingReporter, 'sourceIds' | 'refresh' | 'withdraw'>, log: LedgerLog) {
  const quietly = async <T>(what: string, eventId: string, run: () => Promise<T>, empty: T): Promise<T> => {
    try {
      return await run()
    } catch (err) {
      log(`[calendar] interaction ledger: ${what} failed (interactions.backfill repairs it)`, {
        eventId,
        error: err instanceof Error ? err.message : String(err),
      })
      return empty
    }
  }
  return {
    before: (eventId: string) => quietly('read', eventId, () => reporter.sourceIds(eventId), [] as string[]),
    refresh: (eventId: string, before?: readonly string[]) =>
      quietly<{ reported: number; withdrawn: number } | null>('report', eventId, () => reporter.refresh(eventId, before), null),
    withdraw: (eventId: string, ids: readonly string[]) => quietly('withdraw', eventId, () => reporter.withdraw(ids), undefined),
  }
}

/** What CalendarDeps.meetings does: reports an event again after a change outside its store (an invitation cancelled by mail). */
export type CalendarMeetingsHook = { refresh(eventId: string): Promise<void> }

export function meetingsHook(reporter: Pick<MeetingReporter, 'sourceIds' | 'refresh' | 'withdraw'>, log: LedgerLog = defaultLog): CalendarMeetingsHook {
  const g = guard(reporter, log)
  return {
    async refresh(eventId) {
      await g.refresh(eventId)
    },
  }
}

/**
 * Calendar's store, reporting every change of what meetings exist to the ledger after the change
 * committed: an event made (the app, a tool, a booking, a call, an accepted invitation), moved,
 * cancelled, repeated differently, its guests changed, an instance changed or removed, deleted.
 */
export function reportingCalendarStore(store: CalendarStore, reporter: Pick<MeetingReporter, 'sourceIds' | 'refresh' | 'withdraw'>, log: LedgerLog = defaultLog): CalendarStore {
  const g = guard(reporter, log)
  return {
    ...store,
    async insertEvent(row, attendees) {
      await store.insertEvent(row, attendees)
      // A new event, or a changed instance taking over its occurrence's id: nothing to withdraw.
      await g.refresh(row.recurrenceId ?? row.id, [])
    },
    async updateEvent(id, patch) {
      if (!touchesReport(patch)) return store.updateEvent(id, patch)
      const before = await g.before(id)
      await store.updateEvent(id, patch)
      await g.refresh(id, before)
    },
    async replaceAttendees(eventId, rows) {
      await store.replaceAttendees(eventId, rows)
      // Guests change no id: what the event may hold now is what it may have held before.
      await g.refresh(eventId)
    },
    async deleteEvent(id) {
      const row = await store.getEvent(id)
      const before = await g.before(id)
      await store.deleteEvent(id)
      // A changed instance: its series reports that occurrence again (or its removal withdraws it).
      if (row?.recurrenceId) await g.refresh(row.recurrenceId, before)
      else await g.withdraw(id, before)
    },
  }
}

/**
 * Calendar sync's store (Google / Microsoft, sync/engine.ts), reporting the same way: a pulled event
 * (with its guests), a pulled change, a change of its guests, a pulled delete.
 */
export function reportingSyncStore(store: SyncStore, reporter: Pick<MeetingReporter, 'sourceIds' | 'refresh' | 'withdraw'>, log: LedgerLog = defaultLog): SyncStore {
  const g = guard(reporter, log)
  return {
    ...store,
    async insertEvent(row, guests) {
      await store.insertEvent(row, guests)
      await g.refresh(row.recurrenceId ?? row.id, [])
    },
    async replacePulledGuests(eventId, guests) {
      const changed = await store.replacePulledGuests(eventId, guests)
      // Guests change no id: what the event may hold now is what it may have held before.
      if (changed) await g.refresh(eventId)
      return changed
    },
    async updateEvent(id, patch) {
      if (!touchesReport(patch)) return store.updateEvent(id, patch)
      const before = await g.before(id)
      await store.updateEvent(id, patch)
      await g.refresh(id, before)
    },
    async deleteEvent(id) {
      const before = await g.before(id)
      await store.deleteEvent(id)
      await g.withdraw(id, before)
    },
  }
}
