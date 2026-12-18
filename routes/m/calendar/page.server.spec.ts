import type { ProposalDeps, ProposalMailRef } from '../../../proposals'
import type { CalendarDeps } from '../../../service'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bindTestHost, bindTestPageHost, TestActivations, TestToolRegistry } from 'eigen-sdk/official/test-kernel'

const live = vi.hoisted(() => ({
  deps: null as CalendarDeps | null,
  proposals: null as ProposalDeps | null,
}))
vi.mock('../../../live', () => ({
  calendarDeps: async () => live.deps,
  timeZoneFor: async () => 'Europe/Berlin',
}))
vi.mock('../../../mail-live', () => ({
  proposalDeps: async () => live.proposals,
}))
vi.mock('../../../sync/live', async () => {
  const { memorySyncStore } = await import('../../../sync/store')
  return { syncDeps: async () => ({ store: memorySyncStore(), oauth: { providers: async () => [] } }) }
})

import { memoryInviteStore } from '../../../invite-store'
import {
  memoryProposalStore,
  type ProposalRow,
} from '../../../proposal-store'
import {
  createEvent,
  defaultVisibility,
  getEvent,
  listCalendar,
} from '../../../service'
import { fixture, timed, user } from '../../../test-fixtures'
import { actions, load } from './+page.server'

// The page's error shape comes from the SDK's page host (the core's in the app). Save runs
// calendar.create_event / update_event as the person through the host: a registry over the same deps,
// checking role and input as the core's does; every signed-in id here is a member.
bindTestHost()
const { createCalendarTools } = await import('../../../tools')
const activations = new TestActivations()
await activations.set('calendar', true)
const registry = new TestToolRegistry({ activations })
for (const t of createCalendarTools({ deps: async () => live.deps!, proposalDeps: async () => live.proposals! })) registry.register(t)
bindTestPageHost({
  member: async (userId) => ({ id: userId, role: 'member', roles: ['member'], admin: false }),
  run: (tool, input, call) => registry.execute(tool, input, call),
})

const MAIL = '10000000-0000-4000-8000-000000000001'
const PROPOSAL = '30000000-0000-4000-8000-000000000001'
const mailRef: ProposalMailRef = {
  mailbox: { id: 'b-1', address: 'ana.lind@example.com', aliases: [] },
  message: {
    id: MAIL,
    mailboxId: 'b-1',
    folder: 'inbox',
    subject: 'Re: Call?',
    from: { name: 'Mara Voss', address: 'mara@sender.example' },
    to: [],
    cc: [],
    receivedAt: new Date('2026-11-12T08:00:00Z'),
    textBody: null,
    htmlBody: null,
  },
}
const proposalRow: ProposalRow = {
  id: PROPOSAL,
  memberId: 'ana',
  mailboxId: 'b-1',
  messageId: MAIL,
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
  createdAt: new Date('2026-11-12T08:01:00Z'),
  decidedAt: null,
}

let f: ReturnType<typeof fixture>
let invitations: unknown[]
beforeEach(async () => {
  f = fixture()
  live.deps = f.deps
  invitations = []
  const proposals = memoryProposalStore()
  await proposals.insert(proposalRow)
  live.proposals = {
    calendar: f.deps,
    proposals,
    invites: memoryInviteStore(),
    mail: {
      personalMail: async (userId, messageId) =>
        userId === 'ana' && messageId === MAIL ? mailRef : null,
      sendInvitation: async (_userId, mail) => void invitations.push(mail.to),
    },
  }
})

const signedIn = (id: string) => ({ user: { id, email: `${id}@test` } })
const at = (query: string) => new URL(`http://os.test/m/calendar${query}`)
const post = (entries: Array<[string, string]>) => {
  const body = new FormData()
  for (const [k, v] of entries) body.append(k, v)
  return new Request('http://os.test/m/calendar', { method: 'POST', body })
}
const NOV = { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }

type Loaded = {
  view: string
  date: string
  heading: string
  days: string[]
  timeZone: string
  occurrences: Array<{ title: string; ownerName: string }>
  members: Array<{ id: string; name: string }>
  defaultVisibility: string
  weekNumbers: boolean
  timeZones: string[]
  availability: {
    selected: string[]
    days: string[]
    people: Array<{ memberId: string; name: string; blocks: Array<{ kind: string; title: string | null }> }>
  }
  proposals: Array<{ id: string; title: string }>
  editProposal: string | null
}

describe('/m/calendar', () => {
  it('sends signed-out visitors to /login', async () => {
    await expect(load({ locals: { user: null }, url: at('') } as never)).rejects.toMatchObject({
      status: 302,
      location: '/login',
    })
  })

  it('shows the person’s week in their zone, colleagues to invite, and their default visibility', async () => {
    await createEvent(
      f.deps,
      user('ana'),
      timed('2026-11-18', '10:00', '11:00', { title: 'Planning' }),
    )
    await createEvent(
      f.deps,
      user('ben'),
      timed('2026-11-18', '12:00', '13:00', { title: 'Bens own' }),
    )
    const out = (await load({
      locals: signedIn('ana'),
      url: at('?date=2026-11-18'),
    } as never)) as Loaded
    expect(out).toMatchObject({
      view: 'week',
      date: '2026-11-18',
      heading: '16 – 20 November 2026',
      timeZone: 'Europe/Berlin',
      defaultVisibility: 'busy',
    })
    expect(out.days).toHaveLength(5)
    // A colleague's busy event shows as "Busy" only (Show colleagues' events, on by default).
    expect(out.occurrences.map((o) => o.title)).toEqual(['Planning', 'Busy'])
    expect(out.members.map((m) => m.id)).toEqual(['olga', 'adam', 'ben'])
    expect(out.timeZones).toContain('Europe/Berlin')
    expect(out.availability).toEqual({ selected: [], days: [...out.days, '2026-11-21', '2026-11-22'], people: [] })
  })

  it('privacy mode on: hidden colleagues are not in the picker, no emails, a hidden person reads "Hidden person"', async () => {
    await createEvent(f.deps, user('ben'), timed('2026-11-18', '12:00', '13:00', { title: 'Bens own' }))
    f.setPrivacy(true, ['olga'])
    const out = (await load({ locals: signedIn('ana'), url: at('?date=2026-11-18&with=ben') } as never)) as Loaded
    expect(out.members).toEqual([{ id: 'olga', name: 'Olga Owner' }])
    expect(out.occurrences.map((o) => [o.title, o.ownerName])).toEqual([['Busy', 'Hidden person']])
    expect(out.availability.people.map((p) => [p.memberId, p.name])).toEqual([['ben', 'Hidden person']])
  })

  it('shows colleagues’ availability for the picked people — busy, never the title', async () => {
    await createEvent(
      f.deps,
      user('ben'),
      timed('2026-11-18', '12:00', '13:00', { title: 'Bens own' }),
    )
    const out = (await load({
      locals: signedIn('ana'),
      url: at('?view=day&date=2026-11-18&with=ben'),
    } as never)) as Loaded
    expect(out.availability.selected).toEqual(['ben'])
    expect(
      out.availability.people.map((p) => [p.memberId, p.blocks.map((b) => [b.kind, b.title])]),
    ).toEqual([['ben', [['busy', null]]]])
  })

  it('a month view covers six weeks; a bad address is a 400', async () => {
    const out = (await load({
      locals: signedIn('ana'),
      url: at('?view=month&date=2026-11-18'),
    } as never)) as Loaded
    expect([out.days.length, out.heading]).toEqual([42, 'November 2026'])
    await expect(
      load({ locals: signedIn('ana'), url: at('?view=year') } as never),
    ).rejects.toMatchObject({ status: 400 })
    await expect(
      load({ locals: signedIn('ana'), url: at('?date=2026-13-01') } as never),
    ).rejects.toMatchObject({ status: 400 })
    await expect(
      load({ locals: signedIn('ana'), url: at('?with=zed') } as never),
    ).rejects.toMatchObject({ status: 400 })
  })

  it('saves a new event from the dialog, then changes it; a bad one comes back with the reason', async () => {
    const fields: Array<[string, string]> = [
      ['title', 'Call with Northwind'],
      ['startDay', '2026-11-18'],
      ['startTime', '15:00'],
      ['endDay', '2026-11-18'],
      ['endTime', '15:30'],
      ['timeZone', 'Europe/Berlin'],
      ['visibility', 'private'],
      ['repeat', 'none'],
    ]
    expect(await actions.save({ locals: signedIn('ana'), request: post(fields) } as never)).toEqual(
      { action: 'save', ok: true },
    )
    const [made] = await listCalendar(f.deps, user('ana'), NOV)
    expect(made).toMatchObject({
      title: 'Call with Northwind',
      start: '2026-11-18T14:00:00.000Z',
      event: { visibility: 'private' },
    })
    await actions.save({
      locals: signedIn('ana'),
      request: post([
        ...fields.filter(([k]) => k !== 'title'),
        ['title', 'Renamed'],
        ['id', made.event!.id],
      ]),
    } as never)
    expect((await listCalendar(f.deps, user('ana'), NOV)).map((o) => o.title)).toEqual(['Renamed'])
    const bad = await actions.save({
      locals: signedIn('ana'),
      request: post(
        [...fields, ['endTime', '14:00'] as [string, string]].filter(
          ([k], i, a) => k !== 'endTime' || i === a.length - 1,
        ),
      ),
    } as never)
    expect(bad).toMatchObject({
      status: 400,
      data: {
        action: 'save',
        error: 'An event must end after it starts.',
        agent: { attempted: 'Saving an event in the calendar', code: 'CalendarError' },
      },
    })
  })

  it('deletes one instance or the event; sets the default visibility', async () => {
    const series = await createEvent(
      f.deps,
      user('ana'),
      timed('2026-11-02', '10:00', '10:30', { rrule: 'FREQ=WEEKLY;COUNT=3' }),
    )
    await actions.delete({
      locals: signedIn('ana'),
      request: post([
        ['id', series.id],
        ['occurrenceStart', '2026-11-09T09:00:00.000Z'],
      ]),
    } as never)
    expect((await listCalendar(f.deps, user('ana'), NOV)).map((o) => o.start)).toEqual([
      '2026-11-02T09:00:00.000Z',
      '2026-11-16T09:00:00.000Z',
    ])
    expect(
      await actions.delete({
        locals: signedIn('ana'),
        request: post([['id', series.id]]),
      } as never),
    ).toEqual({ action: 'delete', ok: true })
    expect(await listCalendar(f.deps, user('ana'), NOV)).toEqual([])
    expect(
      await actions.preferences({
        locals: signedIn('ana'),
        request: post([['defaultVisibility', 'company']]),
      } as never),
    ).toEqual({
      action: 'preferences',
      ok: true,
    })
    expect(await defaultVisibility(f.deps, user('ana'))).toBe('company')
    // Someone else's event: not found, as if it didn't exist.
    expect(
      await actions.delete({
        locals: signedIn('ben'),
        request: post([['id', series.id]]),
      } as never),
    ).toMatchObject({ status: 404 })
  })

  it('a colleague invited to an event answers it: Accept, Maybe, Decline (wish 17cd2907, calendar.respond)', async () => {
    const e = await createEvent(f.deps, user('ana'), timed('2026-11-18', '10:00', '11:00', { attendees: [{ memberId: 'ben' }] }))
    const respond = (who: string, response: string) =>
      actions.respond({ locals: signedIn(who), request: post([['eventId', e.id], ['response', response]]) } as never)
    expect(await respond('ben', 'declined')).toEqual({ action: 'respond', ok: true })
    const [seen] = await listCalendar(f.deps, user('ben'), NOV)
    expect(seen.event?.myResponse).toBe('declined')
    expect(await respond('ana', 'accepted')).toMatchObject({ status: 400, data: { action: 'respond' } })
  })

  it('a monthly repeat from the dialog keeps the weekday by default (wish 0dcca583), or the day of the month', async () => {
    const fields: Array<[string, string]> = [
      ['title', 'Quarterly review'],
      ['startDay', '2026-11-10'],
      ['startTime', '10:00'],
      ['endDay', '2026-11-10'],
      ['endTime', '11:00'],
      ['timeZone', 'Europe/Berlin'],
      ['visibility', 'busy'],
      ['repeat', 'MONTHLY'],
      ['repeatInterval', '3'],
    ]
    await actions.save({ locals: signedIn('ana'), request: post(fields) } as never)
    await actions.save({ locals: signedIn('ana'), request: post([...fields, ['repeatMonthlyBy', 'day']]) } as never)
    const rules = (await listCalendar(f.deps, user('ana'), NOV)).map((o) => o.event?.rrule)
    expect(rules.sort()).toEqual(['FREQ=MONTHLY;INTERVAL=3;BYDAY=2TU', 'FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=10'])
  })

  it('week numbers: off by default, turned on and off per person', async () => {
    const weekNumbersOf = async (id: string) =>
      ((await load({ locals: signedIn(id), url: at('') } as never)) as Loaded).weekNumbers
    expect(await weekNumbersOf('ana')).toBe(false)
    expect(
      await actions.weekNumbers({
        locals: signedIn('ana'),
        request: post([['weekNumbers', 'on']]),
      } as never),
    ).toEqual({ action: 'weekNumbers', ok: true })
    expect(await weekNumbersOf('ana')).toBe(true)
    expect(await weekNumbersOf('ben')).toBe(false)
    await actions.weekNumbers({
      locals: signedIn('ana'),
      request: post([['weekNumbers', 'off']]),
    } as never)
    expect(await weekNumbersOf('ana')).toBe(false)
    expect(
      await actions.weekNumbers({
        locals: signedIn('ana'),
        request: post([['weekNumbers', 'maybe']]),
      } as never),
    ).toMatchObject({
      status: 400,
      data: { action: 'weekNumbers' },
    })
  })
})

describe('/m/calendar: reminders and calls (K3)', () => {
  const booked: string[] = []
  const agendas: unknown[] = []
  beforeEach(() => {
    booked.length = 0
    agendas.length = 0
    f.deps.calls = {
      book: async (userId, input) => {
        booked.push(`${userId}:${input.title}`)
        agendas.push(input.agenda)
        return { callId: `call-${booked.length}`, invited: 0 }
      },
      canJoin: async () => false,
      invite: async () => ({ invited: 0 }),
      reschedule: async () => {},
      cancel: async () => 'cancelled' as const,
      notes: async (_userId, callId) => ({ recap: { readable: true as const, text: `Recap of ${callId}` }, transcript: { readable: false as const } }),
    }
  })
  const save = (extra: Array<[string, string]> = []) =>
    post([
      ['title', 'Customer call'],
      ['startDay', '2026-11-16'],
      ['startTime', '10:00'],
      ['endDay', '2026-11-16'],
      ['endTime', '10:30'],
      ['timeZone', 'Europe/Berlin'],
      ['visibility', 'busy'],
      ['repeat', 'none'],
      ['guest', 'ben'],
      ...extra,
    ])

  it('the reminder setting: 10 minutes until chosen, saved per person, a bad one comes back with the reason', async () => {
    const reminderOf = async (id: string) =>
      ((await load({ locals: signedIn(id), url: at('') } as never)) as Loaded & { reminderMinutes: number | null })
        .reminderMinutes
    expect(await reminderOf('ana')).toBe(10)
    expect(
      await actions.reminder({ locals: signedIn('ana'), request: post([['reminderMinutes', '30']]) } as never),
    ).toEqual({ action: 'reminder', ok: true })
    expect(await reminderOf('ana')).toBe(30)
    await actions.reminder({ locals: signedIn('ana'), request: post([['reminderMinutes', 'off']]) } as never)
    expect(await reminderOf('ana')).toBeNull()
    expect(await reminderOf('ben')).toBe(10)
    expect(
      await actions.reminder({ locals: signedIn('ana'), request: post([['reminderMinutes', '7']]) } as never),
    ).toMatchObject({ status: 400, data: { action: 'reminder' } })
  })

  it('the dialog reads a past call’s summary through calendar.call_notes (?/callNotes)', async () => {
    await actions.save({ locals: signedIn('ana'), request: save([['withCall', 'on']]) } as never)
    const [occ] = await listCalendar(f.deps, user('ana'), NOV)
    const out = (await actions.callNotes({ locals: signedIn('ana'), request: post([['eventId', occ.event!.id]]) } as never)) as {
      action: string
      notes: { callId: string; recap: unknown; transcript: unknown }
    }
    expect(out).toMatchObject({ action: 'callNotes', notes: { callId: 'call-1', recap: { readable: true, text: 'Recap of call-1' }, transcript: { readable: false } } })
  })

  it('a new event “With a video call” is saved with its call; Join goes to the call', async () => {
    expect(await actions.save({ locals: signedIn('ana'), request: save([['withCall', 'on']]) } as never)).toEqual({
      action: 'save',
      ok: true,
    })
    expect(booked).toEqual(['ana:Customer call'])
    const [occ] = await listCalendar(f.deps, user('ana'), NOV)
    expect(occ.event).toMatchObject({ callId: 'call-1', joinUrl: '/calls/call-1' })
  })

  it('“Video call in our workspace” books the agenda (itinerary) typed in the dialog with the call — new event and saved one', async () => {
    const agenda = JSON.stringify([
      { title: 'Intro', plannedMinutes: 5 },
      { title: 'Next steps', plannedMinutes: null },
    ])
    expect(
      await actions.save({ locals: signedIn('ana'), request: save([['withCall', 'on'], ['agenda', agenda]]) } as never),
    ).toEqual({ action: 'save', ok: true })
    const e = await createEvent(f.deps, user('ana'), timed('2026-11-16', '12:00', '12:30', { title: 'Follow-up', attendees: [{ memberId: 'ben' }] }))
    expect(
      await actions.save({
        locals: signedIn('ana'),
        request: save([['id', e.id], ['withCall', 'on'], ['agenda', agenda]]),
      } as never),
    ).toEqual({ action: 'save', ok: true })
    const points = [
      { title: 'Intro', plannedMinutes: 5 },
      { title: 'Next steps', plannedMinutes: null },
    ]
    expect(agendas).toEqual([points, points])
  })

  it('Save on a saved event: “Video call in our workspace” ticked adds the call, unticked removes it', async () => {
    const e = await createEvent(f.deps, user('ana'), timed('2026-11-16', '10:00', '10:30', { title: 'Customer call', attendees: [{ memberId: 'ben' }] }))
    expect(await actions.save({ locals: signedIn('ana'), request: save([['id', e.id], ['withCall', 'on']]) } as never)).toEqual({
      action: 'save',
      ok: true,
    })
    expect((await getEvent(f.deps, user('ana'), e.id)).callId).toBe('call-1')
    // Kept ticked: nothing booked twice.
    await actions.save({ locals: signedIn('ana'), request: save([['id', e.id], ['withCall', 'on'], ['hadCall', 'on']]) } as never)
    expect(booked).toEqual(['ana:Customer call'])
    // Unticked: the call comes off before the event is saved, so its time can move in the same Save.
    expect(
      await actions.save({
        locals: signedIn('ana'),
        request: save([['id', e.id], ['hadCall', 'on'], ['startTime', '11:00'], ['endTime', '11:30']]),
      } as never),
    ).toEqual({ action: 'save', ok: true })
    const after = await getEvent(f.deps, user('ana'), e.id)
    expect(after.callId).toBeNull()
  })
})

describe('/m/calendar: appointments from mail (K7)', () => {
  it('lists the person’s open proposals — only theirs — and ?proposal= opens one for editing', async () => {
    const ana = (await load({
      locals: signedIn('ana'),
      url: at(`?proposal=${PROPOSAL}`),
    } as never)) as Loaded
    expect(ana.proposals.map((p) => p.title)).toEqual(['Call with Mara Voss'])
    expect(ana.editProposal).toBe(PROPOSAL)
    const ben = (await load({ locals: signedIn('ben'), url: at('') } as never)) as Loaded
    expect(ben.proposals).toEqual([])
    await expect(
      load({ locals: signedIn('ben'), url: at(`?proposal=${PROPOSAL}`) } as never),
    ).rejects.toMatchObject({ status: 404 })
  })

  it('Accept creates the event and sends the invitation; Dismiss of a decided one is refused', async () => {
    const out = await actions.acceptProposal({
      locals: signedIn('ana'),
      request: post([['proposalId', PROPOSAL]]),
    } as never)
    expect(out).toEqual({ action: 'acceptProposal', ok: true, invited: 1 })
    expect(invitations).toEqual([[{ name: 'Mara Voss', address: 'mara@sender.example' }]])
    expect(
      (await listCalendar(f.deps, user('ana'), NOV)).map((o) => [o.title, o.event?.source]),
    ).toEqual([['Call with Mara Voss', 'email_proposal']])
    expect(
      await actions.dismissProposal({
        locals: signedIn('ana'),
        request: post([['proposalId', PROPOSAL]]),
      } as never),
    ).toMatchObject({ status: 400 })
  })

  it('the dialog’s Save with a proposal accepts it as edited', async () => {
    const out = await actions.save({
      locals: signedIn('ana'),
      request: post([
        ['proposalId', PROPOSAL],
        ['title', 'Q4 call'],
        ['startDay', '2026-11-19'],
        ['startTime', '16:00'],
        ['endDay', '2026-11-19'],
        ['endTime', '16:30'],
        ['timeZone', 'Europe/Berlin'],
        ['visibility', 'busy'],
        ['repeat', 'none'],
        ['guestEmail', 'mara@sender.example'],
        ['guestEmailName', 'Mara Voss'],
      ]),
    } as never)
    expect(out).toEqual({ action: 'save', ok: true, invited: 1 })
    const [made] = await listCalendar(f.deps, user('ana'), NOV)
    expect(await getEvent(f.deps, user('ana'), made!.event!.id)).toMatchObject({
      title: 'Q4 call',
      start: '2026-11-19T15:00:00.000Z',
      source: 'email_proposal',
    })
  })

  it('someone else can’t accept or dismiss it (not found)', async () => {
    expect(
      await actions.acceptProposal({
        locals: signedIn('ben'),
        request: post([['proposalId', PROPOSAL]]),
      } as never),
    ).toMatchObject({ status: 404 })
    expect(
      await actions.dismissProposal({
        locals: signedIn('ben'),
        request: post([['proposalId', PROPOSAL]]),
      } as never),
    ).toMatchObject({ status: 404 })
    expect(invitations).toEqual([])
  })
})

describe('/m/calendar: the work week', () => {
  type Week = { days: string[]; heading: string; week: string; canSetWorkDays: boolean; leftOut: { count: number; weekend: boolean }; availability: { days: string[] } }
  const open = async (id: string) =>
    (await load({ locals: signedIn(id), url: at('?view=week&date=2026-11-18') } as never)) as unknown as Week
  const run = (name: 'weekView' | 'workDays', id: string, entries: Array<[string, string]>) =>
    actions[name]({ locals: signedIn(id), request: post(entries) } as never)

  it('shows Monday to Friday and counts what is on the weekend; the switch is remembered', async () => {
    await createEvent(f.deps, user('ana'), timed('2026-11-21', '10:00', '11:00'))
    expect(await open('ana')).toMatchObject({ week: 'work', heading: '16 – 20 November 2026', leftOut: { count: 1, weekend: true }, canSetWorkDays: false })
    expect((await open('ana')).days.length).toBe(5)
    expect(await run('weekView', 'ana', [['week', 'full']])).toMatchObject({ ok: true })
    expect(await open('ana')).toMatchObject({ week: 'full', heading: '16 – 22 November 2026', leftOut: { count: 0 } })
    expect((await open('ben')).days.length).toBe(5)
  })

  it('an admin sets the company’s work days; a member is refused', async () => {
    expect((await open('adam')).canSetWorkDays).toBe(true)
    expect(await run('workDays', 'adam', [['day', 'TU'], ['day', 'SA']])).toMatchObject({ ok: true })
    expect((await open('ben')).days).toEqual(['2026-11-17', '2026-11-21'])
    expect(await run('workDays', 'ben', [['day', 'MO']])).toMatchObject({ status: 403 })
    expect(await run('workDays', 'adam', [])).toMatchObject({ status: 400 })
  })
})
