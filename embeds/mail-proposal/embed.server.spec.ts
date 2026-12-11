import type { ProposalDeps } from '../../proposals'
import { memoryInviteStore } from '../../invite-store'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bindTestPageHost } from 'eigen-sdk/official/test-kernel'

// The page's error shape comes from the SDK's page host (the core's in the app).
bindTestPageHost()

/**
 * The calendar.mail-proposal embed (plan/calendar.md K7) over the calendar's in-memory stores:
 * on the mail open in Email › Inbox (?m=), for its holder only; Accept and Dismiss.
 * (While Calendar is switched off the embed host renders nothing and refuses its actions:
 * src/lib/module-host/embed.spec.ts.)
 */
const live = vi.hoisted(() => ({ deps: null as unknown }))
vi.mock('../../mail-live', () => ({ proposalDeps: async () => live.deps }))

const { load, actions } = await import('./+embed.server')
const { fixture } = await import('../../test-fixtures')
const { memoryProposalStore } = await import('../../proposal-store')

const ANA_BOX = '20000000-0000-4000-8000-000000000001'
const M1 = '10000000-0000-4000-8000-000000000001'
const M2 = '10000000-0000-4000-8000-000000000002'
const PROPOSAL = '30000000-0000-4000-8000-000000000001'

let userId = 'ana'
let invitations: unknown[] = []

const run = async (query = '') =>
  (await load({
    locals: { user: { id: userId } },
    url: new URL(`https://os.example.com/m/email/inbox${query}`),
  } as never)) as { proposal: { id: string; state: string; title: string } | null }

const post = (name: 'acceptProposal' | 'dismissProposal', fields: Record<string, string>) => {
  const body = new FormData()
  for (const [k, v] of Object.entries(fields)) body.set(k, v)
  return actions[name]({
    locals: { user: { id: userId } },
    request: new Request('http://x/', { method: 'POST', body }),
  } as never)
}

beforeEach(async () => {
  userId = 'ana'
  invitations = []
  const c = fixture()
  const proposals = memoryProposalStore()
  await proposals.insert({
    id: PROPOSAL,
    memberId: 'ana',
    mailboxId: ANA_BOX,
    messageId: M2,
    state: 'open',
    title: 'Call with Mara Voss',
    startsAt: new Date('2026-11-19T14:00:00Z'),
    endsAt: new Date('2026-11-19T14:30:00Z'),
    timeZone: 'Europe/Berlin',
    location: null,
    call: null,
    attendees: [{ email: 'mara@sender.example', name: 'Mara Voss' }],
    eventId: null,
    organizer: null,
    allDay: false,
    rrule: null,
    replacesEventId: null,
    createdAt: new Date('2026-11-12T09:01:00Z'),
    decidedAt: null,
  })
  const mail = {
    id: M2,
    mailboxId: ANA_BOX,
    folder: 'inbox',
    subject: 'Re: Numbers',
    from: { name: 'Mara Voss', address: 'mara@sender.example' },
    to: [{ name: null, address: 'ana.lind@example.com' }],
    cc: [],
    receivedAt: new Date('2026-11-12T09:00:00Z'),
    textBody: 'Thursday 15:00 works.',
    htmlBody: null,
  }
  const deps: ProposalDeps = {
    calendar: c.deps,
    proposals,
    invites: memoryInviteStore(),
    mail: {
      personalMail: async (holder, messageId) =>
        holder === 'ana' && messageId === M2
          ? { mailbox: { id: ANA_BOX, address: 'ana.lind@example.com', aliases: [] }, message: mail }
          : null,
      sendInvitation: async (_u, m) => void invitations.push(m.to),
    },
  }
  live.deps = deps
})

describe('calendar.mail-proposal embed', () => {
  it('shows on that mail for its holder, not on others, nor without a mail', async () => {
    expect((await run(`?m=${M2}`)).proposal).toMatchObject({
      id: PROPOSAL,
      state: 'open',
      title: 'Call with Mara Voss',
    })
    expect((await run(`?m=${M1}`)).proposal).toBeNull()
    expect((await run()).proposal).toBeNull()
    expect((await run('?m=not-a-mail')).proposal).toBeNull()
    userId = 'ben'
    expect((await run(`?m=${M2}`)).proposal).toBeNull()
  })

  it('Accept adds it and sends the invitation; the mail then says so', async () => {
    expect(await post('acceptProposal', { proposalId: PROPOSAL })).toEqual({
      action: 'acceptProposal',
      ok: true,
      invited: 1,
    })
    expect(invitations).toEqual([[{ name: 'Mara Voss', address: 'mara@sender.example' }]])
    expect((await run(`?m=${M2}`)).proposal).toMatchObject({ state: 'accepted' })
  })

  it('Dismiss closes it; someone else can’t touch it', async () => {
    userId = 'ben'
    expect(await post('dismissProposal', { proposalId: PROPOSAL })).toMatchObject({ status: 404 })
    userId = 'ana'
    expect(await post('dismissProposal', { proposalId: PROPOSAL })).toEqual({
      action: 'dismissProposal',
      ok: true,
    })
    expect((await run(`?m=${M2}`)).proposal).toMatchObject({ state: 'dismissed' })
  })

  it('an unknown proposal is not found', async () => {
    expect(await post('acceptProposal', { proposalId: '' })).toMatchObject({ status: 404 })
    expect(invitations).toEqual([])
  })
})
