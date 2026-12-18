import type { InvitationPerson } from './ics'
import type { InviteStore } from './invite-store'
import type { AppointmentChat } from './mail-extract'
import type { ProposalRow, ProposalStore } from './proposal-store'
import type { CalendarDeps, EventInput } from './service'
import type { EventDto, ProposalDto } from './types'
import { randomUUID } from 'node:crypto'
import { companyLocale, type Locale } from 'eigen-sdk/official'
import { calendarErrorMessages as t } from './error-messages'
import { CalendarError } from './errors'
import { invitationIcs, replyIcs } from './ics'
import { extractAppointment } from './mail-extract'
import { createEvent, deleteEvent, realNameOf, updateEvent, type Actor } from './service'
import { localOf, localSpan } from './time'

/**
 * Appointments from mail (plan/calendar.md §7, K7) and their invitation (§5,
 * K4). Owner decision (2026-11-12): always a proposal — nothing is added to a
 * calendar or sent on its own.
 * - A mail received into a member's own personal inbox is read by the
 *   gateway (./mail-extract.ts); an agreed appointment becomes an open
 *   proposal. Shared mailboxes are not read: no single person's calendar, and
 *   an invitation would go out from a team address.
 * - Only the mailbox holder sees a proposal, and only while the mail is in
 *   their mailbox (inbox privacy). The owner, admins and the agent see none.
 * - The holder accepts (as found, or as edited in the event dialog) → the
 *   event (source `email_proposal`, external id = the mail) and the iMIP
 *   invitation to the guests outside the company, sent from the holder's own
 *   mailbox so replies come back to them. If the invitation can't go out the
 *   event is removed again and the proposal stays open. Or they dismiss it.
 * - The agent never accepts, dismisses or sends.
 * Kernel events carry ids and counts only.
 */

export type ProposalMailPerson = { name: string | null; address: string }

export type ProposalMailRef = {
  mailbox: { id: string; address: string; aliases: string[] }
  message: {
    id: string
    mailboxId: string
    folder: string
    subject: string
    from: ProposalMailPerson
    to: ProposalMailPerson[]
    cc: ProposalMailPerson[]
    receivedAt: Date
    textBody: string | null
    htmlBody: string | null
  }
}

/**
 * The invitation mail: plain text plus the iCalendar REQUEST built for the sending mailbox (the
 * organizer), or with `method: 'REPLY'` the answer to an invitation the holder got (built for the
 * sending mailbox as the attendee).
 */
export type InvitationMail = {
  mailboxId: string
  to: InvitationPerson[]
  subject: string
  text: string
  method?: 'REQUEST' | 'REPLY'
  ics: (sender: InvitationPerson) => string
}

/** The mail service refused the invitation (a disabled mailbox, an unverified domain, a suppressed address …). */
export class InvitationNotSent extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'InvitationNotSent'
  }
}

/** The mail side (the inbox, live): reading the holder's own mail and sending from their mailbox. */
export type ProposalMail = {
  /** The mail when it sits in this member's own personal mailbox; null otherwise (shared, someone else's, gone). */
  personalMail(userId: string, messageId: string): Promise<ProposalMailRef | null>
  /** Sends from the member's mailbox; throws InvitationNotSent when the mail service refuses. */
  sendInvitation(userId: string, mail: InvitationMail): Promise<void>
}

export type ProposalDeps = {
  calendar: CalendarDeps
  proposals: ProposalStore
  mail: ProposalMail
  /** The invitations received by mail, to answer the organiser of one (./invites.ts). */
  invites: Pick<InviteStore, 'forProposal'>
}

export type ScanDeps = ProposalDeps & {
  chat: AppointmentChat
  /** The member's own time zone (what "15 Uhr" means when the mail says no zone). */
  timeZoneFor: (userId: string) => Promise<string>
}

const now = (d: ProposalDeps) => (d.calendar.now ? d.calendar.now() : new Date())
const newId = (d: ProposalDeps) => (d.calendar.newId ? d.calendar.newId() : randomUUID())
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const notFound = () => new CalendarError('not_found', 'calendar_err_proposal_not_found')

/** The person deciding: a member of the company, never the agent. */
async function holderOf(d: ProposalDeps, actor: Actor): Promise<string> {
  if (actor.kind === 'agent') throw new CalendarError('forbidden', 'calendar_err_proposal_holder_only')
  if (!(await d.calendar.roleOf(actor.userId))) throw new CalendarError('forbidden', 'calendar_err_members_only')
  return actor.userId
}

function dto(row: ProposalRow, ref: ProposalMailRef): ProposalDto {
  const span = localSpan(row.startsAt, row.endsAt, row.timeZone, row.allDay)
  return {
    id: row.id,
    state: row.state,
    title: row.title,
    start: row.startsAt.toISOString(),
    end: row.endsAt.toISOString(),
    timeZone: row.timeZone,
    localStart: span.start,
    localEnd: span.end,
    location: row.location,
    call: row.call,
    attendees: row.attendees.map((g) => ({ ...g })),
    eventId: row.eventId,
    organizer: row.organizer && { ...row.organizer },
    allDay: row.allDay,
    rrule: row.rrule,
    replacesEventId: row.replacesEventId,
    mail: { messageId: ref.message.id, mailboxId: ref.mailbox.id, subject: ref.message.subject, from: { ...ref.message.from } },
  }
}

/** The proposal with its mail, if it is this member's and the mail is still in their mailbox. */
async function visible(d: ProposalDeps, userId: string, row: ProposalRow | null): Promise<{ row: ProposalRow; ref: ProposalMailRef } | null> {
  if (!row || row.memberId !== userId) return null
  const ref = await d.mail.personalMail(userId, row.messageId)
  if (!ref || ref.mailbox.id !== row.mailboxId) return null
  return { row, ref }
}

async function ownProposal(d: ProposalDeps, userId: string, rawId: unknown) {
  if (typeof rawId !== 'string' || !UUID.test(rawId)) throw notFound()
  const found = await visible(d, userId, await d.proposals.get(rawId.toLowerCase()))
  if (!found) throw notFound()
  return found
}

// ── scanning (the job, off the request path) ──────────────────────────────────

export type ScanOutcome = 'filed' | 'none' | 'skipped' | 'exists'

/** Reads one received mail of the member's own inbox; an agreed appointment becomes an open proposal. */
export async function scanMail(d: ScanDeps, job: { userId: string; messageId: string }): Promise<ScanOutcome> {
  if (await d.proposals.forMessage(job.messageId)) return 'exists'
  const ref = await d.mail.personalMail(job.userId, job.messageId)
  if (!ref || ref.message.folder !== 'inbox') return 'skipped'
  const member = (await d.calendar.members()).find((m) => m.id === job.userId)
  if (!member) return 'skipped'
  const at = now(d)
  const found = await extractAppointment(d.chat, {
    userId: job.userId,
    mail: {
      subject: ref.message.subject,
      from: ref.message.from,
      to: ref.message.to,
      cc: ref.message.cc,
      receivedAt: ref.message.receivedAt,
      text: ref.message.textBody,
      html: ref.message.htmlBody,
    },
    reader: { name: member.name, addresses: [ref.mailbox.address, ...ref.mailbox.aliases], timeZone: await d.timeZoneFor(job.userId) },
    now: at,
  })
  if (!found) return 'none'
  const row: ProposalRow = {
    id: newId(d),
    memberId: job.userId,
    mailboxId: ref.mailbox.id,
    messageId: ref.message.id,
    state: 'open',
    ...found,
    eventId: null,
    organizer: null,
    allDay: false,
    rrule: null,
    replacesEventId: null,
    createdAt: at,
    decidedAt: null,
  }
  if (!(await d.proposals.insert(row))) return 'exists'
  await d.calendar.audit({ type: 'calendar.proposal_filed', principalId: job.userId, payload: { id: row.id, messageId: row.messageId } })
  return 'filed'
}

// ── reading ───────────────────────────────────────────────────────────────────

/** The member's open proposals, soonest first (Calendar shows them). */
export async function openProposals(d: ProposalDeps, actor: Actor): Promise<ProposalDto[]> {
  const userId = await holderOf(d, actor)
  const out: ProposalDto[] = []
  for (const row of await d.proposals.open(userId)) {
    const found = await visible(d, userId, row)
    if (found) out.push(dto(found.row, found.ref))
  }
  return out
}

/** The proposal found in one mail (any state), for the reader; null when there is none or it isn't theirs. */
export async function proposalForMail(d: ProposalDeps, actor: Actor, messageId: string): Promise<ProposalDto | null> {
  const userId = await holderOf(d, actor)
  const found = await visible(d, userId, await d.proposals.forMessage(messageId))
  return found ? dto(found.row, found.ref) : null
}

// ── deciding ──────────────────────────────────────────────────────────────────

/** The event input a proposal stands for (what Accept creates when nothing was edited). */
export function proposalEventInput(p: Pick<ProposalRow, 'title' | 'startsAt' | 'endsAt' | 'timeZone' | 'location' | 'call' | 'attendees' | 'allDay' | 'rrule'>): EventInput {
  const span = localSpan(p.startsAt, p.endsAt, p.timeZone, p.allDay)
  return {
    title: p.title,
    allDay: p.allDay,
    start: span.start,
    end: span.end,
    timeZone: p.timeZone,
    rrule: p.rrule,
    // A call's link is where it happens; with a place too, the link goes in the notes.
    location: p.location ?? p.call,
    notes: p.location && p.call ? p.call : null,
    attendees: p.attendees.map((g) => (g.name ? { email: g.email, name: g.name } : { email: g.email })),
  }
}

/** A moved invitation says nothing about guests the person added to their event. */
function withoutGuests(input: EventInput): EventInput {
  const rest = { ...input }
  delete rest.attendees
  return rest
}

const longDay = (wall: string, locale: Locale) =>
  new Intl.DateTimeFormat(locale === 'de' ? 'de-DE' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${wall.slice(0, 10)}T00:00:00Z`))

/**
 * The invitation's plain text (the calendar part is what calendar apps read). Its guests are outside
 * the company, with no language of their own here: it reads in the company's.
 */
export function invitationText(e: EventDto, organizerName: string, locale: Locale): string {
  const start = localOf(e.start, e.timeZone)
  const end = localOf(e.end, e.timeZone)
  const when =
    start.day === end.day
      ? `${longDay(start.day, locale)}, ${start.time} – ${end.time} (${e.timeZone})`
      : `${longDay(start.day, locale)}, ${start.time} – ${longDay(end.day, locale)}, ${end.time} (${e.timeZone})`
  return [
    t.t('calendar_mail_invites_you', locale, { organizer: organizerName, title: e.title }),
    '',
    t.t('calendar_mail_when', locale, { when }),
    ...(e.location ? [t.t('calendar_mail_where', locale, { where: e.location })] : []),
    ...(e.notes ? ['', e.notes] : []),
    '',
    t.t('calendar_mail_attached', locale),
  ].join('\n')
}

export type AcceptResult = { event: EventDto; invited: number }

/**
 * The holder's answer to the organiser of an invitation they got by mail (owner, 2026-12-11:
 * Accept answers "accepted", Dismiss "declined"), an iCalendar REPLY from the mailbox it came
 * to. False when the proposal was read from a mail's words: there is no invitation to answer.
 */
async function answerOrganizer(
  d: ProposalDeps,
  userId: string,
  row: ProposalRow,
  ref: ProposalMailRef,
  answer: 'ACCEPTED' | 'DECLINED',
): Promise<boolean> {
  const invite = await d.invites.forProposal(row.id)
  if (!invite) return false
  // The organiser is outside the company, with no language of their own here: the company's.
  const line = t.t(answer === 'ACCEPTED' ? 'calendar_mail_accepted' : 'calendar_mail_declined', await companyLocale(), { title: invite.title })
  const stamp = now(d)
  await d.mail.sendInvitation(userId, {
    mailboxId: ref.mailbox.id,
    to: [{ name: invite.organizer.name, address: invite.organizer.email }],
    subject: line,
    text: line,
    method: 'REPLY',
    ics: (attendee) =>
      replyIcs({
        uid: invite.uid,
        recurrenceId: invite.recurrenceId,
        sequence: invite.sequence,
        stamp,
        start: invite.startsAt,
        end: invite.endsAt,
        summary: invite.title,
        organizer: { name: invite.organizer.name, address: invite.organizer.email },
        attendee,
        answer,
      }),
  })
  return true
}

/**
 * Accept: the event on the holder's calendar and the invitation to its guests
 * outside the company; for an invitation they got, the answer "accepted" to its organiser. `edited` = the event dialog's fields (Edit → Save).
 * An updated invitation changes the event accepted before instead of adding one.
 * Claimed first, so two accepts never both run; any failure undoes the event
 * and reopens the proposal.
 */
export async function acceptProposal(d: ProposalDeps, actor: Actor, rawId: unknown, edited?: EventInput): Promise<AcceptResult> {
  const userId = await holderOf(d, actor)
  const { row, ref } = await ownProposal(d, userId, rawId)
  if (row.state !== 'open' || !(await d.proposals.decide(row.id, 'accepted', now(d)))) {
    throw new CalendarError('invalid', 'calendar_err_proposal_decided')
  }
  let added: string | null = null
  let answering = false
  try {
    const input = edited ?? proposalEventInput(row)
    let event: EventDto
    if (row.replacesEventId !== null) {
      event = await updateEvent(d.calendar, actor, row.replacesEventId, edited ?? withoutGuests(input))
    } else {
      event = await createEvent(d.calendar, actor, input, { source: 'email_proposal', externalId: row.messageId })
      added = event.id
    }
    const guests = event.attendees.filter((a) => a.email !== null).map((a) => ({ name: a.name === a.email ? null : a.name, address: a.email! }))
    if (guests.length > 0) {
      const e = event
      const domain = ref.mailbox.address.slice(ref.mailbox.address.lastIndexOf('@') + 1)
      const stamp = now(d)
      const locale = await companyLocale()
      await d.mail.sendInvitation(userId, {
        mailboxId: ref.mailbox.id,
        to: guests,
        subject: t.t('calendar_mail_invitation_subject', locale, { title: e.title }),
        // The guests get the organiser's real name (mail out, never a view: privacy mode does not apply).
        text: invitationText(e, await realNameOf(d.calendar, e.ownerId), locale),
        ics: (organizer) =>
          invitationIcs({
            uid: `${e.id}@${domain}`,
            stamp,
            start: new Date(e.start),
            end: new Date(e.end),
            summary: e.title,
            description: e.notes,
            location: e.location,
            organizer,
            attendees: guests,
            repeat: e.rrule ? { rrule: e.rrule, timeZone: e.timeZone } : null,
          }),
      })
    }
    answering = true
    const answered = await answerOrganizer(d, userId, row, ref, 'ACCEPTED')
    await d.proposals.setEvent(row.id, event.id)
    await d.calendar.audit({
      type: 'calendar.proposal_accepted',
      principalId: userId,
      payload: { id: row.id, eventId: event.id, invited: guests.length, edited: edited !== undefined, answered },
    })
    return { event, invited: guests.length }
  } catch (err) {
    if (added !== null) await deleteEvent(d.calendar, actor, added)
    await d.proposals.reopen(row.id)
    if (err instanceof InvitationNotSent) {
      throw new CalendarError('upstream', answering ? 'calendar_err_answer_not_sent_nothing_added' : 'calendar_err_invitation_not_sent', { reason: err.message }, { cause: err })
    }
    throw err
  }
}

/**
 * Dismiss: closes it, nothing is added; for an invitation they got, the answer "declined" goes
 * to its organiser (owner, 2026-12-11). When that can't be sent it stays open.
 */
export async function dismissProposal(d: ProposalDeps, actor: Actor, rawId: unknown): Promise<void> {
  const userId = await holderOf(d, actor)
  const { row, ref } = await ownProposal(d, userId, rawId)
  if (row.state !== 'open' || !(await d.proposals.decide(row.id, 'dismissed', now(d)))) {
    throw new CalendarError('invalid', 'calendar_err_proposal_decided')
  }
  let answered: boolean
  try {
    answered = await answerOrganizer(d, userId, row, ref, 'DECLINED')
  } catch (err) {
    await d.proposals.reopen(row.id)
    if (err instanceof InvitationNotSent) {
      throw new CalendarError('upstream', 'calendar_err_answer_not_sent_still_open', { reason: err.message }, { cause: err })
    }
    throw err
  }
  await d.calendar.audit({ type: 'calendar.proposal_dismissed', principalId: userId, payload: { id: row.id, answered } })
}
