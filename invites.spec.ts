import { describe, expect, it } from 'vitest'
import type { InvitationMailRef } from 'eigen-sdk/official'
import { memoryInteractions } from 'eigen-sdk/official/test-kernel'
import { memoryInviteStore } from './invite-store'
import { inviteItems, receiveInvitation, type ReceiveDeps } from './invites'
import { memoryProposalStore } from './proposal-store'
import { acceptProposal, dismissProposal, openProposals, InvitationNotSent, type InvitationMail, type ProposalDeps } from './proposals'
import { invitationOfEvent, meetingReporter, meetingsHook, reportingCalendarStore } from './meetings'
import { listCalendar } from './service'
import { fixture, user } from './test-fixtures'

/** Invitations by mail over the in-memory stores (fixture clock: 12 November 2026, 09:00 UTC). */

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const OWN = { id: 'own-box', kind: 'personal' as const, addresses: ['ana.lind@example.com'] }
const TEAM = { id: 'team-box', kind: 'shared' as const, addresses: ['info@example.com'] }
type Opts = { seq?: number; at?: string; method?: string; title?: string; box?: InvitationMailRef['mailbox']; organizer?: string; extra?: string[] }

function setup() {
  const f = fixture()
  const proposals = memoryProposalStore()
  const invites = memoryInviteStore()
  const mails = new Map<string, { ref: InvitationMailRef; ics: string }>()
  const pushes: Array<{ to: string; title: string; body: string; url: string }> = []
  const logs: string[] = []
  let broken = false
  const readable = (messageId: string) => mails.get(messageId)?.ref ?? null
  const d: ReceiveDeps = {
    calendar: f.deps,
    proposals,
    invites,
    readerOf: async () => ({ locale: 'en', timeZone: 'Europe/Berlin' }),
    mail: { invitationMail: async (_u, m) => readable(m), calendarParts: async (_u, m) => [mails.get(m)!.ics] },
    push: async (to, { title, body, url }) => {
      if (broken) throw new Error('push service down')
      pushes.push({ to, title, body, url })
    },
    log: (line) => void logs.push(line),
  }
  const sent: InvitationMail[] = []
  const pd: ProposalDeps = {
    calendar: f.deps,
    proposals,
    invites,
    mail: {
      personalMail: async (_u, m) => {
        const ref = readable(m)
        if (!ref || ref.mailbox.kind !== 'personal') return null
        return {
          mailbox: { id: ref.mailbox.id, address: ref.mailbox.addresses[0], aliases: [] },
          message: { id: m, mailboxId: ref.mailbox.id, folder: ref.folder, subject: 'x', from: { name: null, address: 'mara@sender.example' }, to: [], cc: [], receivedAt: new Date(), textBody: null, htmlBody: null },
        }
      },
      sendInvitation: async (_u, mail) => void sent.push(mail),
    },
  }
  const arrive = (n: number, o: Opts = {}, who = 'ana') => {
    const [from, to] = (o.at ?? '20261119T140000Z/20261119T150000Z').split('/')
    mails.set(id(n), {
      ref: { messageId: id(n), folder: 'inbox', mailbox: o.box ?? OWN },
      ics: ['BEGIN:VCALENDAR', `METHOD:${o.method ?? 'REQUEST'}`, 'BEGIN:VEVENT', 'UID:u-1', `ORGANIZER;CN=Mara Voss:mailto:${o.organizer ?? 'mara@sender.example'}`, `SEQUENCE:${o.seq ?? 0}`, `DTSTART:${from}`, `DTEND:${to}`, `SUMMARY:${o.title ?? 'Planning'}`, ...(o.extra ?? []), 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'),
    })
    return receiveInvitation(d, { userId: who, messageId: id(n) })
  }
  const events = () => listCalendar(f.deps, user('ana'), { from: '2026-11-16T00:00:00Z', to: '2026-11-30T00:00:00Z' })
  return { d, pd, arrive, pushes, logs, sent, mails, proposals, invites, events, breakPush: (b: boolean) => (broken = b) }
}
const LATER = '20261120T090000Z/20261120T100000Z'
const mailUrl = (n: number, box = 'own-box') => `/m/email/inbox?box=${box}&m=${id(n)}`

describe('an invitation arrives by mail', () => {
  it('tells the person once: title, time, organiser, and the mail where they accept it', async () => {
    const s = setup()
    expect(await s.arrive(1)).toBe('told')
    expect(s.pushes).toEqual([{ to: 'ana', title: 'Invitation: Planning', body: 'Thu 19 Nov, 15:00–16:00 · from Mara Voss', url: mailUrl(1) }])
    const [item] = await inviteItems(s.d, 'ana')
    expect(item).toMatchObject({ kind: 'calendar_invite', title: 'Invitation: Planning', href: mailUrl(1) })
    const [p] = await openProposals(s.pd, user('ana'))
    expect(p).toMatchObject({ title: 'Planning', organizer: { email: 'mara@sender.example', name: 'Mara Voss' }, attendees: [], localStart: '2026-11-19T15:00' })
    expect(await s.events()).toEqual([])
  })

  const ANA = { name: 'Ana Lind', address: 'ana@own.example' }

  it('accepting adds the event and answers the organiser "accepted" (no invitation of our own); the bell forgets it', async () => {
    const s = setup()
    await s.arrive(1)
    const [p] = await openProposals(s.pd, user('ana'))
    await acceptProposal(s.pd, user('ana'), p.id)
    expect((await s.events()).map((e) => e.title)).toEqual(['Planning'])
    expect(s.sent).toHaveLength(1)
    const [reply] = s.sent
    expect(reply).toMatchObject({ method: 'REPLY', to: [{ name: 'Mara Voss', address: 'mara@sender.example' }], subject: 'Accepted: Planning' })
    const ics = reply.ics(ANA)
    expect(ics).toContain('METHOD:REPLY')
    expect(ics).toContain('UID:u-1')
    expect(ics).toContain('SEQUENCE:0')
    expect(ics).toContain('ORGANIZER;CN=Mara Voss:mailto:mara@sender.example')
    expect(ics).toContain('ATTENDEE;CN=Ana Lind;PARTSTAT=ACCEPTED:mailto:ana@own.example')
    expect(await inviteItems(s.d, 'ana')).toEqual([])
  })

  it('dismissing answers the organiser "declined" and adds nothing; when that can\'t be sent it stays open', async () => {
    const s = setup()
    await s.arrive(1)
    const [p] = await openProposals(s.pd, user('ana'))
    await dismissProposal(s.pd, user('ana'), p.id)
    expect(await s.events()).toEqual([])
    expect(s.sent).toHaveLength(1)
    expect(s.sent[0]).toMatchObject({ method: 'REPLY', subject: 'Declined: Planning' })
    expect(s.sent[0].ics(ANA)).toContain('ATTENDEE;CN=Ana Lind;PARTSTAT=DECLINED:mailto:ana@own.example')

    const refused = setup()
    await refused.arrive(1)
    refused.pd.mail.sendInvitation = async () => {
      throw new InvitationNotSent('the mailbox is disabled')
    }
    const [q] = await openProposals(refused.pd, user('ana'))
    await expect(dismissProposal(refused.pd, user('ana'), q.id)).rejects.toThrow(/still open: the mailbox is disabled/)
    expect((await openProposals(refused.pd, user('ana'))).map((x) => x.id)).toEqual([q.id])
  })

  it('the same invitation in several mailboxes, or a retried job, tells once; the own mailbox is where it opens', async () => {
    const s = setup()
    expect(await s.arrive(1, { box: TEAM })).toBe('told')
    expect(await openProposals(s.pd, user('ana'))).toEqual([])
    expect(await s.arrive(2)).toBe('quiet')
    expect(await s.arrive(2)).toBe('quiet')
    expect(s.pushes.length).toBe(1)
    expect((await inviteItems(s.d, 'ana')).map((i) => i.href)).toEqual([mailUrl(2)])
    expect((await openProposals(s.pd, user('ana'))).length).toBe(1)
  })

  it('a shared mailbox tells each of its people', async () => {
    const s = setup()
    await s.arrive(1, { box: TEAM }, 'ana')
    await s.arrive(1, { box: TEAM }, 'ben')
    expect(s.pushes.map((p) => [p.to, p.url])).toEqual([['ana', mailUrl(1, 'team-box')], ['ben', mailUrl(1, 'team-box')]])
  })

  it('a newer version with another time tells again and replaces the open proposal; other changes are quiet', async () => {
    const s = setup()
    await s.arrive(1)
    const [before] = await inviteItems(s.d, 'ana')
    expect(await s.arrive(2, { seq: 1, title: 'Planning 2027' })).toBe('quiet')
    expect((await inviteItems(s.d, 'ana'))[0]).toMatchObject({ key: before.key, title: 'Invitation: Planning 2027' })
    expect(await s.arrive(3, { seq: 2, at: LATER })).toBe('told')
    expect(s.pushes.at(-1)).toMatchObject({ title: 'New time: Planning', body: 'Fri 20 Nov, 10:00–11:00 · from Mara Voss' })
    expect((await inviteItems(s.d, 'ana'))[0].key).not.toBe(before.key)
    expect((await openProposals(s.pd, user('ana'))).map((p) => p.localStart)).toEqual(['2026-11-20T10:00'])
    // An old version coming late changes nothing.
    expect(await s.arrive(4, { seq: 1 })).toBe('quiet')
    expect(s.pushes.length).toBe(2)
  })

  it('a new time for an accepted one: Accept moves the event instead of adding a second', async () => {
    const s = setup()
    await s.arrive(1)
    await acceptProposal(s.pd, user('ana'), (await openProposals(s.pd, user('ana')))[0].id)
    await s.arrive(2, { seq: 1, at: LATER })
    const [p] = await openProposals(s.pd, user('ana'))
    expect(p.replacesEventId).not.toBeNull()
    await acceptProposal(s.pd, user('ana'), p.id)
    expect((await s.events()).map((e) => e.start)).toEqual(['2026-11-20T09:00:00.000Z'])
  })

  it('a cancellation says so once and closes the open proposal', async () => {
    const s = setup()
    await s.arrive(1)
    expect(await s.arrive(2, { method: 'CANCEL', seq: 1, box: TEAM })).toBe('told')
    expect(await s.arrive(3, { method: 'CANCEL', seq: 1 })).toBe('quiet')
    expect(s.pushes.at(-1)).toMatchObject({ title: 'Cancelled: Planning' })
    expect(await openProposals(s.pd, user('ana'))).toEqual([])
    expect((await inviteItems(s.d, 'ana')).map((i) => i.title)).toEqual(['Cancelled: Planning'])
  })

  it('a cancelled one that is on the calendar opens its day; the event stays until the person removes it', async () => {
    const s = setup()
    await s.arrive(1)
    await acceptProposal(s.pd, user('ana'), (await openProposals(s.pd, user('ana')))[0].id)
    await s.arrive(2, { method: 'CANCEL', seq: 1 })
    expect(s.pushes.at(-1)?.url).toBe('/m/calendar?view=day&date=2026-11-19')
    expect((await s.events()).length).toBe(1)
  })

  it('a dismissed, thrown-away or past one leaves the bell; a past one is not pushed', async () => {
    const s = setup()
    await s.arrive(1)
    s.mails.get(id(1))!.ref.folder = 'trash'
    expect(await inviteItems(s.d, 'ana')).toEqual([])
    s.mails.get(id(1))!.ref.folder = 'inbox'
    await dismissProposal(s.pd, user('ana'), (await openProposals(s.pd, user('ana')))[0].id)
    expect(await inviteItems(s.d, 'ana')).toEqual([])
    const past = setup()
    expect(await past.arrive(1, { at: '20261101T090000Z/20261101T100000Z' })).toBe('quiet')
    expect(await inviteItems(past.d, 'ana')).toEqual([])
  })

  it('a failed push is sent by the retried job, without a second proposal', async () => {
    const s = setup()
    s.breakPush(true)
    await expect(s.arrive(1)).rejects.toThrow('push service down')
    s.breakPush(false)
    expect(await s.arrive(1)).toBe('told')
    expect(s.pushes.length).toBe(1)
    expect(s.proposals.rows.size).toBe(1)
  })

  it('not told: an answer, the person’s own invitation, a mail they can’t read; an unreadable part is logged', async () => {
    const s = setup()
    expect(await s.arrive(1, { method: 'REPLY' })).toBe('none')
    expect(await s.arrive(2, { organizer: 'ana.lind@example.com' })).toBe('skipped')
    expect(await receiveInvitation(s.d, { userId: 'ana', messageId: id(99) })).toBe('skipped')
    expect(await s.arrive(3, { at: 'soon/later' })).toBe('none')
    expect(s.logs).toEqual(['[calendar] an invitation in a received mail could not be read'])
    expect(s.pushes).toEqual([])
  })
})

describe('the interaction ledger', () => {
  /** The calendar reporting its meetings (meetings.ts) over the same in-memory stores. */
  function reporting() {
    const s = setup()
    const host = memoryInteractions()
    const calendar = s.d.calendar
    const reporter = meetingReporter({
      store: calendar.store,
      members: calendar.members,
      invitationOf: (event) => invitationOfEvent({ proposals: s.proposals, invites: s.invites }, event),
      ledger: {
        report: (reports, options) => host.report('calendar', reports, options),
        withdraw: (ids) => host.withdraw('calendar', ids),
        isOptedOut: (userId) => host.isOptedOut(userId),
      },
      now: () => new Date('2026-11-12T09:00:00Z'),
    })
    calendar.store = reportingCalendarStore(calendar.store, reporter)
    calendar.meetings = meetingsHook(reporter)
    return { ...s, held: () => [...host.rows.values()] }
  }

  it('an accepted invitation is a meeting its organiser organised (its UID the exchange); a new time moves it', async () => {
    const s = reporting()
    await s.arrive(1)
    expect(s.held()).toEqual([])
    await acceptProposal(s.pd, user('ana'), (await openProposals(s.pd, user('ana')))[0].id)
    expect(s.held()).toEqual([
      expect.objectContaining({
        sourceKind: 'meeting',
        direction: 'meeting',
        occurredAt: new Date('2026-11-19T14:00:00Z'),
        memberUserId: 'ana',
        via: 'ana@example.com',
        exchangeId: 'u-1',
        participants: [
          { address: 'mara@sender.example', role: 'from' },
          { address: 'ana@example.com', role: 'guest' },
        ],
      }),
    ])
    await s.arrive(2, { seq: 1, at: LATER })
    await acceptProposal(s.pd, user('ana'), (await openProposals(s.pd, user('ana')))[0].id)
    expect(s.held().map((r) => [r.occurredAt.toISOString(), r.exchangeId])).toEqual([['2026-11-20T09:00:00.000Z', 'u-1']])
  })

  it('its organiser cancelling it withdraws it (the event stays); inviting again reports it again', async () => {
    const s = reporting()
    await s.arrive(1)
    await acceptProposal(s.pd, user('ana'), (await openProposals(s.pd, user('ana')))[0].id)
    expect(s.held()).toHaveLength(1)
    await s.arrive(2, { method: 'CANCEL', seq: 1 })
    expect(s.held()).toEqual([])
    expect((await s.events()).length).toBe(1)
    await s.arrive(3, { seq: 2 })
    expect(s.held()).toHaveLength(1)
  })

  it('an invitation dismissed is no meeting', async () => {
    const s = reporting()
    await s.arrive(1)
    await dismissProposal(s.pd, user('ana'), (await openProposals(s.pd, user('ana')))[0].id)
    expect(s.held()).toEqual([])
  })
})
