import type { InviteRow, InviteStore } from './invite-store'
import type { ProposalRow } from './proposal-store'
import type { ProposalDeps } from './proposals'
import { randomUUID } from 'node:crypto'
import { m } from './m'
import type { CalendarInviteItem } from './published/ports'
import type { InvitationMailRef } from 'eigen-sdk/official'
import { IcsError, readInvitation, type Invitation } from './ics-read'
import { addDays, localOf } from './time'

/**
 * Invitations that arrive by mail (wish: "send notification on email calendar
 * invite"). A real invitation is the mail's text/calendar part, METHOD:REQUEST
 * or CANCEL (./ics-read.ts), never words in the mail, and no model reads it.
 * - Each person who reads the mailbox is told once per invitation (its UID),
 *   however many of their mailboxes it reached: on their bell and devices.
 *   A newer version (higher SEQUENCE) with another time tells them again; so
 *   does a cancellation. Anything else updates quietly.
 * - In the person's own mailbox it becomes a proposal (Accept / Edit /
 *   Dismiss on the mail and in Calendar): nothing is added on its own. A moved
 *   one replaces the open proposal, or moves the event accepted before; a
 *   cancelled one closes the open proposal (an accepted event stays until the
 *   person removes it). A shared mailbox is nobody's own calendar: the
 *   notification opens the mail there.
 */

export type InviteMail = {
  /** A mail this person may read (their own or a shared mailbox); null otherwise. */
  invitationMail(userId: string, messageId: string): Promise<InvitationMailRef | null>
  /** The text/calendar parts of that mail, in order. */
  calendarParts(userId: string, messageId: string): Promise<string[]>
}

export type InviteReader = { locale: 'en' | 'de'; timeZone: string }
export type InvitePush = (memberId: string, payload: { title: string; body: string; url: string; tag: string }) => Promise<void>

export type InviteDeps = Pick<ProposalDeps, 'calendar' | 'proposals'> & {
  mail: InviteMail
  invites: InviteStore
  readerOf: (memberId: string) => Promise<InviteReader>
}
export type ReceiveDeps = InviteDeps & { push: InvitePush; log: (line: string, fields: Record<string, string>) => void }

const now = (d: InviteDeps) => (d.calendar.now ? d.calendar.now() : new Date())
const newId = (d: InviteDeps) => (d.calendar.newId ? d.calendar.newId() : randomUUID())

type Timing = Pick<InviteRow, 'startsAt' | 'endsAt' | 'allDay' | 'rrule'>
const sameTime = (a: Timing, b: Timing) =>
  a.startsAt.getTime() === b.startsAt.getTime() && a.endsAt.getTime() === b.endsAt.getTime() && a.allDay === b.allDay && a.rrule === b.rrule

/** The first part that is an invitation or a cancellation; a part that can't be read is logged (ids only). */
function invitationIn(d: ReceiveDeps, parts: readonly string[], timeZone: string, messageId: string): Invitation | null {
  for (const part of parts) {
    try {
      const found = readInvitation(part, timeZone)
      if (found) return found
    } catch (err) {
      if (!(err instanceof IcsError)) throw err
      d.log('[calendar] an invitation in a received mail could not be read', { messageId, reason: err.message })
    }
  }
  return null
}

export type ReceiveOutcome = 'none' | 'skipped' | 'told' | 'quiet'

/**
 * One received mail with a calendar part, for one person. `none`: it carries no
 * invitation (the mail's text may still hold an appointment). Safe to run again:
 * a retried job neither files nor pushes twice.
 */
export async function receiveInvitation(d: ReceiveDeps, job: { userId: string; messageId: string }): Promise<ReceiveOutcome> {
  const mail = await d.mail.invitationMail(job.userId, job.messageId)
  if (!mail || mail.folder !== 'inbox') return 'skipped'
  const reader = await d.readerOf(job.userId)
  const inv = invitationIn(d, await d.mail.calendarParts(job.userId, job.messageId), reader.timeZone, job.messageId)
  if (!inv) return 'none'
  // The person's own invitation coming back to them.
  if (mail.mailbox.addresses.includes(inv.organizer.email)) return 'skipped'

  const row = await settle(d, job.userId, mail, inv)
  if (!row) return 'quiet'
  if (row.messageId === mail.messageId && (mail.mailbox.kind === 'personal' || row.kind === 'cancelled')) await propose(d, row, mail, inv)
  await reportAccepted(d, row)
  if (row.pushedAt !== null || isOver(row, now(d))) return 'quiet'
  if (!(await d.invites.claimPush(row.id, row.changedAt, now(d)))) return 'quiet'
  try {
    const current = (await d.invites.get(row.memberId, row.uid, row.recurrenceId))!
    await d.push(job.userId, { ...(await words(d, current, reader)), tag: `calendar-invite-${row.id}` })
  } catch (err) {
    await d.invites.releasePush(row.id, row.changedAt)
    throw err
  }
  return 'told'
}

/**
 * The interaction ledger (meetings.ts): the event accepted from this invitation is reported anew —
 * withdrawn when its organiser cancelled it, reported again when they invite again.
 */
async function reportAccepted(d: InviteDeps, row: InviteRow): Promise<void> {
  if (!d.calendar.meetings) return
  const current = await d.invites.get(row.memberId, row.uid, row.recurrenceId)
  if (!current?.proposalId) return
  const proposal = await d.proposals.get(current.proposalId)
  const eventId = proposal?.eventId ?? proposal?.replacesEventId ?? null
  if (eventId !== null) await d.calendar.meetings.refresh(eventId)
}

/** Brings the person's row to this mail's version; null when the mail is older than what they know. */
async function settle(d: InviteDeps, memberId: string, mail: InvitationMailRef, inv: Invitation): Promise<InviteRow | null> {
  const known = await d.invites.get(memberId, inv.uid, inv.recurrenceId)
  const at = now(d)
  const details = {
    sequence: inv.sequence,
    title: inv.title,
    organizer: inv.organizer,
    startsAt: inv.startsAt,
    endsAt: inv.endsAt,
    allDay: inv.allDay,
    rrule: inv.rrule,
    mailboxId: mail.mailbox.id,
    messageId: mail.messageId,
  }
  const raced = () => new Error('calendar: the invitation changed while it was read (the job is retried)')
  if (!known) {
    // One date of a series they know: a change to it, not a new invitation.
    const series = inv.recurrenceId === '' ? null : await d.invites.get(memberId, inv.uid, '')
    const kind = inv.kind === 'cancel' ? 'cancelled' : series ? 'moved' : 'invited'
    const row: InviteRow = { id: newId(d), memberId, uid: inv.uid, recurrenceId: inv.recurrenceId, kind, ...details, proposalId: null, changedAt: at, pushedAt: null }
    if (!(await d.invites.insert(row))) throw raced()
    return row
  }
  if (inv.sequence < known.sequence) return null
  let next: InviteRow
  if (inv.kind === 'cancel') {
    if (known.kind === 'cancelled') return known
    next = { ...known, ...details, kind: 'cancelled', changedAt: at, pushedAt: null }
  } else if (inv.sequence > known.sequence) {
    const again = known.kind === 'cancelled'
    next = { ...known, ...details }
    if (again || !sameTime(known, inv)) next = { ...next, kind: again ? 'invited' : 'moved', changedAt: at, pushedAt: null }
  } else {
    if (known.kind === 'cancelled') return known
    // The same version in their own mailbox after a shared one: that is where they accept it.
    if (known.messageId === mail.messageId || mail.mailbox.kind !== 'personal' || (await d.proposals.forMessage(known.messageId))) return known
    next = { ...known, mailboxId: mail.mailbox.id, messageId: mail.messageId }
  }
  if (!(await d.invites.replace(known, next))) throw raced()
  return next
}

/** The proposal of an invitation in the person's own mailbox, brought in line with it. */
async function propose(d: InviteDeps, row: InviteRow, mail: InvitationMailRef, inv: Invitation): Promise<void> {
  const before = row.proposalId ? await d.proposals.get(row.proposalId) : null
  if (row.kind === 'cancelled') {
    if (before?.state === 'open') await d.proposals.decide(before.id, 'dismissed', now(d))
    return
  }
  if (before?.messageId === mail.messageId) return
  // Decided already, and the time is the one they decided on: nothing to ask again.
  if (before && before.state !== 'open' && sameTime(before, inv)) return
  // One date of a series they got as a whole: Calendar has the series, the mail has the change.
  const ofSeries = inv.recurrenceId !== '' && (await d.invites.get(row.memberId, row.uid, '')) !== null
  if (inv.holdable && !ofSeries) {
    const at = now(d)
    const proposal: ProposalRow = {
      id: newId(d),
      memberId: row.memberId,
      mailboxId: mail.mailbox.id,
      messageId: mail.messageId,
      state: 'open',
      title: inv.title === '' ? m.calendar_invite_no_title({}, { locale: (await d.readerOf(row.memberId)).locale }) : inv.title,
      startsAt: inv.startsAt,
      endsAt: inv.endsAt,
      timeZone: inv.timeZone,
      location: inv.location,
      call: null,
      // The organiser invites; accepting sends no invitation of our own.
      attendees: [],
      eventId: null,
      organizer: inv.organizer,
      allDay: inv.allDay,
      rrule: inv.rrule,
      replacesEventId: before ? (before.eventId ?? before.replacesEventId) : null,
      createdAt: at,
      decidedAt: null,
    }
    const stored = (await d.proposals.insert(proposal)) ? proposal : await d.proposals.forMessage(mail.messageId)
    if (!stored) throw new Error(`calendar: the proposal of mail ${mail.messageId} is gone`)
    await d.invites.setProposal(row.id, stored.id)
    if (stored.id === proposal.id) await d.calendar.audit({ type: 'calendar.proposal_filed', principalId: row.memberId, payload: { id: proposal.id, messageId: proposal.messageId } })
  }
  if (before?.state === 'open') await d.proposals.decide(before.id, 'dismissed', now(d))
}

// ── what the person reads ─────────────────────────────────────────────────────

/** An invitation stays on the bell this long after it last changed. */
export const BELL_DAYS = 14

const isOver = (row: InviteRow, at: Date) => row.rrule === null && row.endsAt <= at

function when(row: InviteRow, to: InviteReader): string {
  const start = localOf(row.startsAt, to.timeZone)
  const end = localOf(row.endsAt, to.timeZone)
  const day = (d: string) =>
    new Intl.DateTimeFormat(to.locale === 'de' ? 'de-DE' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))
  let text: string
  if (row.allDay) {
    const last = addDays(end.day, -1)
    text = last > start.day ? `${day(start.day)} – ${day(last)}` : day(start.day)
  } else text = start.day === end.day ? `${day(start.day)}, ${start.time}–${end.time}` : `${day(start.day)}, ${start.time} – ${day(end.day)}, ${end.time}`
  return row.rrule === null ? text : `${text} (${m.calendar_invite_repeats({}, { locale: to.locale })})`
}

/** Title, time and organiser, and where it opens: the mail (Accept / Dismiss), or the day of an event that was cancelled. */
async function words(d: InviteDeps, row: InviteRow, to: InviteReader): Promise<{ title: string; body: string; url: string }> {
  const locale = { locale: to.locale }
  const title = row.title === '' ? m.calendar_invite_no_title({}, locale) : row.title
  const heading = { invited: m.calendar_invite_new, moved: m.calendar_invite_moved, cancelled: m.calendar_invite_cancelled }[row.kind]
  const proposal = row.kind === 'cancelled' && row.proposalId ? await d.proposals.get(row.proposalId) : null
  const onCalendar = proposal ? (proposal.eventId ?? proposal.replacesEventId) : null
  return {
    title: heading({ title }, locale),
    body: m.calendar_invite_detail({ when: when(row, to), organizer: row.organizer.name ?? row.organizer.email }, locale),
    url: onCalendar
      ? `/m/calendar?view=day&date=${localOf(proposal!.startsAt, to.timeZone).day}`
      : `/m/email/inbox?${new URLSearchParams({ box: row.mailboxId, m: row.messageId })}`,
  }
}

/**
 * The person's invitations on their bell (the port `calendar.invites`): until
 * they accept or dismiss it, it is over, or BELL_DAYS passed; and only while
 * they may still read the mail and have not thrown it away. The key carries
 * the change, so a new time or a cancellation is unread again.
 */
export async function inviteItems(d: InviteDeps, userId: string): Promise<CalendarInviteItem[]> {
  const at = now(d)
  const rows = (await d.invites.changedSince(userId, new Date(at.getTime() - BELL_DAYS * 86_400_000))).filter((r) => !isOver(r, at))
  if (rows.length === 0) return []
  const reader = await d.readerOf(userId)
  const out: CalendarInviteItem[] = []
  for (const row of rows) {
    const mail = await d.mail.invitationMail(userId, row.messageId)
    if (!mail || mail.folder === 'trash' || mail.folder === 'spam') continue
    if (row.kind !== 'cancelled' && row.proposalId && (await d.proposals.get(row.proposalId))?.state !== 'open') continue
    const { title, body, url } = await words(d, row, reader)
    out.push({ key: `calendar_invite:${row.id}:${row.changedAt.toISOString()}`, kind: 'calendar_invite', title, detail: body, href: url, at: row.changedAt.toISOString() })
  }
  return out
}
