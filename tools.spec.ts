import type { ProposalDeps, ProposalMailRef } from './proposals'
import type { FreeBusyDto, OccurrenceDto } from './types'
import { describe, expect, it } from 'vitest'
import { bindTestReaderLocale, testBrainPrincipal } from 'eigen-sdk/official/test-kernel'
import type { ToolContext } from 'eigen-sdk/official'
import { CALENDAR_TOOL_NAMES, CALENDAR_UNGATED_SAVE_TOOLS, CALENDAR_WRITE_TOOLS, calendarManifest } from './manifest'
import { memoryInviteStore } from './invite-store'
import { memoryProposalStore } from './proposal-store'
import { createEvent, defaultVisibility, listCalendar } from './service'
import { fixture, timed, user } from './test-fixtures'
import type { EventDecide } from './event-parse'
import { createCalendarTools } from './tools'

/** An agent principal that is no person (an API key of no member). */
const agentCtx: ToolContext = {
  principal: { id: 'orchestrator', kind: 'agent', roles: ['admin', 'agent'] },
  requestId: 'r1',
}
/** The company brain acting as this member (CB3: the principal IS the person). */
const brainFor = (id: string): ToolContext => ({
  principal: testBrainPrincipal({ id, roles: ['member'] }, 'orchestrator'),
  requestId: 'r3',
})
const humanCtx = (id: string): ToolContext => ({
  principal: { id, kind: 'human', roles: ['admin'] },
  requestId: 'r2',
})

async function setup(opts: { agentPerson?: string | null } = {}) {
  const f = fixture()
  await createEvent(
    f.deps,
    user('ana'),
    timed('2026-11-16', '10:00', '11:00', { title: 'Doctor', visibility: 'private' }),
  )
  await createEvent(
    f.deps,
    user('ben'),
    timed('2026-11-16', '12:00', '13:00', { title: 'Lunch with Mara' }),
  )
  const proposals = memoryProposalStore()
  const sent: string[] = []
  const mailRef: ProposalMailRef = {
    mailbox: { id: BOX, address: 'ana.lind@example.com', aliases: [] },
    message: {
      id: MAIL_ID,
      mailboxId: BOX,
      folder: 'inbox',
      subject: 'Re: Call?',
      from: { name: 'Mara Voss', address: 'mara@sender.example' },
      to: [{ name: 'Ana Lind', address: 'ana.lind@example.com' }],
      cc: [],
      receivedAt: new Date('2026-11-12T08:59:00Z'),
      textBody: 'Thursday 15:00 works',
      htmlBody: null,
    },
  }
  const pdeps: ProposalDeps = {
    calendar: f.deps,
    proposals,
    invites: memoryInviteStore(),
    mail: {
      personalMail: async (userId, messageId) =>
        userId === 'ana' && messageId === MAIL_ID ? mailRef : null,
      sendInvitation: async (_userId, m) => {
        sent.push(...m.to.map((t) => t.address))
      },
    },
  }
  const list = createCalendarTools({
    deps: async () => f.deps,
    proposalDeps: async () => pdeps,
    agentPerson: async () => opts.agentPerson ?? null,
    now: () => new Date('2026-11-15T08:00:00Z'),
  })
  return { f, proposals, sent, tools: Object.fromEntries(list.map((t) => [t.name, t])) }
}

const MAIL_ID = '10000000-0000-4000-8000-000000000001'
const BOX = '20000000-0000-4000-8000-000000000001'

async function fileProposal(s: Awaited<ReturnType<typeof setup>>) {
  await s.proposals.insert({
    id: '30000000-0000-4000-8000-000000000001',
    memberId: 'ana',
    mailboxId: BOX,
    messageId: MAIL_ID,
    state: 'open',
    title: 'Call with Mara Voss',
    startsAt: new Date('2026-11-19T14:00:00Z'),
    endsAt: new Date('2026-11-19T14:30:00Z'),
    timeZone: 'Europe/Berlin',
    location: null,
    call: null,
    attendees: [{ email: 'mara@sender.example', name: 'Mara Voss' }],
    eventId: null, organizer: null, allDay: false, rrule: null, replacesEventId: null,
    createdAt: new Date('2026-11-12T09:00:00Z'),
    decidedAt: null,
  })
  return '30000000-0000-4000-8000-000000000001'
}

const week = { from: '2026-11-16T00:00:00Z', to: '2026-11-23T00:00:00Z' }

type ListOut = { from: string; to: string; occurrences: OccurrenceDto[] }

describe('calendar.* tools', () => {
  it('match the manifest; reads are reads, every write but saving your own event is approval-gated', async () => {
    expect(createCalendarTools().map((t) => t.name)).toEqual([...CALENDAR_TOOL_NAMES])
    const { tools } = await setup()
    for (const name of ['calendar.list', 'calendar.free_busy', 'calendar.proposals'])
      expect(tools[name].auditClass).toBe('read')
    for (const name of CALENDAR_WRITE_TOOLS) {
      expect(tools[name].auditClass).not.toBe('read')
      expect(tools[name].approvalRisk).toBeDefined()
    }
    expect(tools['calendar.accept_proposal']).toMatchObject({
      auditClass: 'external',
      approvalRisk: 'external',
    })
    // Owner 2026-12-11: saving your own event never waits, like the app's Save.
    for (const name of CALENDAR_WRITE_TOOLS)
      expect(calendarManifest.approvalGated?.includes(name)).toBe(
        !(CALENDAR_UNGATED_SAVE_TOOLS as readonly string[]).includes(name),
      )
  })

  it('create, change one occurrence, change the series, delete one occurrence, delete the series — as the person', async () => {
    const { f, tools } = await setup()
    const ctx = brainFor('ben')
    const { event } = (await tools['calendar.create_event'].handler(ctx, {
      title: 'Standup',
      all_day: false,
      start: '2026-11-16T09:00',
      end: '2026-11-16T09:15',
      time_zone: 'Europe/Berlin',
      rrule: 'FREQ=DAILY;COUNT=3',
      attendees: [{ member_id: 'ana' }, { email: 'guest@outside.example', name: 'Gus' }],
      visibility: 'company',
    })) as { event: { id: string; ownerId: string; attendees: unknown[] } }
    expect(event.ownerId).toBe('ben')
    expect(event.attendees).toHaveLength(2)
    const titles = async () =>
      (await listCalendar(f.deps, user('ben'), week)).map((o) => `${o.start} ${o.title}`)
    expect(await titles()).toHaveLength(4) // three standups + lunch

    await tools['calendar.update_event'].handler(ctx, {
      id: event.id,
      occurrence_start: '2026-11-17T08:00:00.000Z',
      title: 'Standup (moved topic)',
    })
    expect(await titles()).toContain('2026-11-17T08:00:00.000Z Standup (moved topic)')
    await tools['calendar.update_event'].handler(ctx, { id: event.id, title: 'Daily' })
    expect(await titles()).toContain('2026-11-16T08:00:00.000Z Daily')

    await tools['calendar.delete_event'].handler(ctx, {
      id: event.id,
      occurrence_start: '2026-11-18T08:00:00.000Z',
    })
    expect((await titles()).some((t) => t.startsWith('2026-11-18T08:00'))).toBe(false)
    expect(await tools['calendar.delete_event'].handler(ctx, { id: event.id })).toEqual({
      deleted: event.id,
    })
    expect((await titles()).filter((t) => t.includes('Daily'))).toEqual([])
  })

  it('a person cannot change someone else’s event; an agent that is no person has no calendar to write', async () => {
    const { f, tools } = await setup()
    const [lunch] = await listCalendar(f.deps, user('ben'), week)
    await expect(
      tools['calendar.update_event'].handler(humanCtx('ana'), {
        id: lunch!.event!.id,
        title: 'Mine now',
      }),
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(
      tools['calendar.create_event'].handler(agentCtx, {
        title: 'X',
        all_day: false,
        start: '2026-11-16T09:00',
        end: '2026-11-16T10:00',
        time_zone: 'UTC',
      }),
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('sets the person’s default visibility of new events', async () => {
    const { f, tools } = await setup()
    expect(
      await tools['calendar.set_default_visibility'].handler(humanCtx('ana'), {
        visibility: 'company',
      }),
    ).toEqual({ visibility: 'company' })
    expect(await defaultVisibility(f.deps, user('ana'))).toBe('company')
    await expect(
      tools['calendar.set_default_visibility'].handler(humanCtx('ana'), { visibility: 'public' }),
    ).rejects.toThrow()
  })

  it('appointments found in mail: listed for their holder only, accepted (with edits, invitation sent) or dismissed', async () => {
    const s = await setup()
    const id = await fileProposal(s)
    const { proposals } = (await s.tools['calendar.proposals'].handler(humanCtx('ana'), {})) as {
      proposals: Array<{ id: string }>
    }
    expect(proposals.map((p) => p.id)).toEqual([id])
    expect(await s.tools['calendar.proposals'].handler(humanCtx('ben'), {})).toEqual({
      proposals: [],
    })

    const out = (await s.tools['calendar.accept_proposal'].handler(humanCtx('ana'), {
      proposal_id: id,
      event: {
        title: 'Call with Mara',
        all_day: false,
        start: '2026-11-19T16:00',
        end: '2026-11-19T16:30',
        time_zone: 'Europe/Berlin',
        attendees: [{ email: 'mara@sender.example' }],
      },
    })) as { event: { title: string; start: string }; invited: number }
    expect(out).toMatchObject({
      event: { title: 'Call with Mara', start: '2026-11-19T15:00:00.000Z' },
      invited: 1,
    })
    expect(s.sent).toEqual(['mara@sender.example'])
    await expect(
      s.tools['calendar.dismiss_proposal'].handler(humanCtx('ana'), { proposal_id: id }),
    ).rejects.toMatchObject({ code: 'invalid' })
  })

  it('dismisses an appointment found in mail; nothing is added', async () => {
    const s = await setup()
    const id = await fileProposal(s)
    await expect(
      s.tools['calendar.dismiss_proposal'].handler(humanCtx('ben'), { proposal_id: id }),
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(
      await s.tools['calendar.dismiss_proposal'].handler(humanCtx('ana'), { proposal_id: id }),
    ).toEqual({ dismissed: id })
    expect(await s.tools['calendar.proposals'].handler(humanCtx('ana'), {})).toEqual({
      proposals: [],
    })
    expect(s.sent).toEqual([])
  })

  it('calendar.list is the person’s own calendar — the brain acting as Ben sees Ben’s, not Ana’s', async () => {
    const { tools } = await setup()
    const out = (await tools['calendar.list'].handler(brainFor('ben'), {})) as ListOut
    // Defaults: from the start of today (UTC) for 7 days.
    expect([out.from, out.to]).toEqual(['2026-11-15T00:00:00.000Z', '2026-11-22T00:00:00.000Z'])
    expect(out.occurrences.map((o) => o.title)).toEqual(['Lunch with Mara'])
    const ana = (await tools['calendar.list'].handler(humanCtx('ana'), {
      from: '2026-11-16T00:00:00Z',
      to: '2026-11-17T00:00:00Z',
    })) as ListOut
    // A colleague's busy event shows as "Busy" only (Show colleagues' events, on by default; cerberus d08fe8dc).
    expect(ana.occurrences.map((o) => o.title)).toEqual(['Doctor', 'Busy'])
  })

  it('an agent key that belongs to a person is that person', async () => {
    const { tools } = await setup({ agentPerson: 'ben' })
    const out = (await tools['calendar.list'].handler(agentCtx, {})) as ListOut
    expect(out.occurrences.map((o) => o.title)).toEqual(['Lunch with Mara'])
  })

  it('an agent principal that is no person has no calendar to list', async () => {
    const { tools } = await setup()
    await expect(tools['calendar.list'].handler(agentCtx, {})).rejects.toMatchObject({
      code: 'forbidden',
    })
  })

  it('calendar.free_busy shows colleagues’ time with the visibility labels, never private titles', async () => {
    const { tools } = await setup()
    const out = (await tools['calendar.free_busy'].handler(brainFor('ben'), {
      member_ids: ['ana', 'ben'],
      from: '2026-11-16T00:00:00Z',
      to: '2026-11-17T00:00:00Z',
    })) as { people: FreeBusyDto[] }
    expect(out.people.map((p) => [p.name, p.blocks.map((b) => [b.kind, b.title])])).toEqual([
      ['Ana Lind', [['out_of_office', null]]],
      ['Ben Ode', [['busy', null]]],
    ])
    expect(JSON.stringify(out)).not.toContain('Doctor')
  })

  it('rejects unknown keys and bad ranges', async () => {
    const { tools } = await setup()
    await expect(
      tools['calendar.list'].handler(humanCtx('ana'), { owner: 'ben' }),
    ).rejects.toThrow()
    await expect(
      tools['calendar.free_busy'].handler(humanCtx('ana'), {
        member_ids: ['ben'],
        from: '2026-11-16T00:00:00Z',
      }),
    ).rejects.toThrow()
  })
})

describe('calendar.* tools: reminders and calls', () => {
  it('calendar.settings_get reads and calendar.set_reminder sets the person’s own reminder lead', async () => {
    const { tools } = await setup()
    expect(tools['calendar.settings_get'].auditClass).toBe('read')
    expect(await tools['calendar.settings_get'].handler(brainFor('ana'), {})).toEqual({
      default_visibility: 'busy',
      week_numbers: false,
      reminder_minutes: 10,
      week_view: 'work',
      show_colleagues: true,
      work_days: ['MO', 'TU', 'WE', 'TH', 'FR'],
    })
    expect(await tools['calendar.set_reminder'].handler(brainFor('ana'), { minutes: 30 })).toEqual({
      minutes: 30,
    })
    expect(await tools['calendar.set_reminder'].handler(brainFor('ben'), { minutes: null })).toEqual({
      minutes: null,
    })
    expect(await tools['calendar.settings_get'].handler(brainFor('ana'), {})).toMatchObject({
      reminder_minutes: 30,
    })
    expect(await tools['calendar.settings_get'].handler(brainFor('ben'), {})).toMatchObject({
      reminder_minutes: null,
    })
    await expect(
      tools['calendar.set_reminder'].handler(brainFor('ana'), { minutes: 7 }),
    ).rejects.toMatchObject({ code: 'invalid' })
    await expect(
      tools['calendar.set_reminder'].handler(agentCtx, { minutes: 10 }),
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(tools['calendar.set_reminder'].activity!({ minutes: null }, undefined)).toBe(
      'Turned calendar reminders off',
    )
  })

  it('calendar.set_week_view is the person’s own; calendar.set_work_days is the company’s, for admins only', async () => {
    const { tools } = await setup()
    const settings = (id: string) => tools['calendar.settings_get'].handler(humanCtx(id), {})
    expect(await tools['calendar.set_week_view'].handler(brainFor('ana'), { week: 'full' })).toEqual({ week: 'full' })
    expect(await settings('ana')).toMatchObject({ week_view: 'full' })
    expect(await settings('ben')).toMatchObject({ week_view: 'work' })
    expect(tools['calendar.set_work_days'].permission).toEqual({ roles: ['admin'] })
    await expect(tools['calendar.set_work_days'].handler(humanCtx('ana'), { days: ['MO'] })).rejects.toMatchObject({ code: 'forbidden' })
    expect(await tools['calendar.set_work_days'].handler(humanCtx('adam'), { days: ['SA', 'TU'] })).toEqual({ days: ['TU', 'SA'] })
    expect(await settings('ben')).toMatchObject({ work_days: ['TU', 'SA'] })
    await expect(tools['calendar.set_work_days'].handler(humanCtx('adam'), { days: [] })).rejects.toThrow()
  })

  it('calendar.set_show_colleagues is the person’s own; calendar.list follows it', async () => {
    const { tools } = await setup()
    const list = async (id: string) =>
      ((await tools['calendar.list'].handler(humanCtx(id), { from: '2026-11-16T00:00:00Z', to: '2026-11-17T00:00:00Z' })) as { occurrences: Array<{ title: string; view: string }> }).occurrences
    // Ben's lunch is busy: Ana sees "Busy", never its title; her own private Doctor stays hers alone.
    expect((await list('ana')).map((o) => [o.title, o.view])).toEqual([['Doctor', 'full'], ['Busy', 'busy']])
    expect((await list('ben')).map((o) => [o.title, o.view])).toEqual([['Lunch with Mara', 'full']])
    expect(await tools['calendar.set_show_colleagues'].handler(brainFor('ana'), { on: false })).toEqual({ show_colleagues: false })
    expect(await tools['calendar.settings_get'].handler(humanCtx('ana'), {})).toMatchObject({ show_colleagues: false })
    expect((await list('ana')).map((o) => o.title)).toEqual(['Doctor'])
  })

  it('calendar.add_call books a call for the event (external: guests get mail); calendar.remove_call takes it off', async () => {
    const { f, tools } = await setup()
    const booked: string[] = []
    f.deps.calls = {
      book: async (userId, input) => {
        booked.push(`${userId}:${input.title}:${input.memberIds.join(',')}`)
        return { callId: 'call-1', invited: 0 }
      },
      canJoin: async () => false,
      invite: async () => ({ invited: 0 }),
      reschedule: async () => {},
      cancel: async () => 'cancelled' as const,
      notes: async (userId) => ({ recap: { readable: true as const, text: `recap for ${userId}` }, transcript: { readable: false as const } }),
    }
    expect(tools['calendar.add_call']).toMatchObject({
      auditClass: 'external',
      approvalRisk: 'external',
    })
    const { event } = (await tools['calendar.create_event'].handler(brainFor('ben'), {
      title: 'Sync',
      all_day: false,
      start: '2026-11-17T09:00',
      end: '2026-11-17T09:30',
      time_zone: 'Europe/Berlin',
      attendees: [{ member_id: 'ana' }],
    })) as { event: { id: string } }
    const added = (await tools['calendar.add_call'].handler(brainFor('ben'), { id: event.id })) as {
      event: { callId: string; joinUrl: string }
    }
    expect(added.event).toMatchObject({ callId: 'call-1', joinUrl: '/calls/call-1' })
    expect(booked).toEqual(['ben:Sync:ana'])
    // The guest finds the call on the event in their own calendar.
    const list = (await tools['calendar.list'].handler(brainFor('ana'), week)) as ListOut
    expect(list.occurrences.find((o) => o.title === 'Sync')?.event?.joinUrl).toBe('/calls/call-1')
    // After the call the guest reads its summary in the event, as themselves (calendar.call_notes).
    expect(tools['calendar.call_notes'].auditClass).toBe('read')
    expect(await tools['calendar.call_notes'].handler(brainFor('ana'), { id: event.id })).toEqual({
      notes: { eventId: event.id, callId: 'call-1', recap: { readable: true, text: 'recap for ana' }, transcript: { readable: false } },
    })
    const removed = (await tools['calendar.remove_call'].handler(brainFor('ben'), {
      id: event.id,
    })) as { event: { callId: null } }
    expect(removed.event.callId).toBeNull()
    await expect(
      tools['calendar.add_call'].handler(brainFor('ben'), { id: event.id, call_id: 'not-mine' }),
    ).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('calendar.create_event with a video call (round 12-10)', () => {
  it('with_call books the call for the new event (call_link: another provider); notes are kept', async () => {
    const { f, tools } = await setup()
    const booked: Array<{ title: string; externalUrl: string | null; guests: string[] }> = []
    f.deps.calls = {
      book: async (_userId, input) => {
        booked.push({ title: input.title, externalUrl: input.externalUrl, guests: input.guests })
        return { callId: 'call-9', invited: 1 }
      },
      canJoin: async () => true,
      invite: async () => ({ invited: 0 }),
      reschedule: async () => {},
      cancel: async () => 'cancelled' as const,
      notes: async () => ({ recap: { readable: false as const }, transcript: { readable: false as const } }),
    }
    const { event } = (await tools['calendar.create_event'].handler(brainFor('ben'), {
      title: 'Kick-off',
      all_day: false,
      start: '2026-11-18T10:00',
      end: '2026-11-18T11:00',
      time_zone: 'Europe/Berlin',
      notes: 'Bring the numbers',
      attendees: [{ email: 'kunde@example.org' }],
      with_call: true,
      call_link: 'https://zoom.us/j/1',
    })) as { event: { callId: string; notes: string } }
    expect(event).toMatchObject({ callId: 'call-9', notes: 'Bring the numbers' })
    expect(booked).toEqual([{ title: 'Kick-off', externalUrl: 'https://zoom.us/j/1', guests: ['kunde@example.org'] }])
    await expect(
      tools['calendar.create_event'].handler(brainFor('ben'), {
        title: 'X',
        all_day: false,
        start: '2026-11-18T10:00',
        end: '2026-11-18T11:00',
        time_zone: 'Europe/Berlin',
        call_link: 'https://zoom.us/j/1',
      }),
    ).rejects.toMatchObject({ code: 'invalid' })
  })
})

describe('calendar.event_parse (wish baf740d2)', () => {
  function parseTool(seen: Array<{ kind: string; people?: string[] }>) {
    const f = fixture()
    const decide: EventDecide = {
      one: async (kind) => ({ choice: kind.id === 'calendar.event_start_hour' ? 'h14' : kind.id === 'calendar.event_end_hour' ? 'h15' : kind.id === 'calendar.event_quarter' ? 'm00' : kind.choices.includes('unsaid') ? 'unsaid' : kind.id === 'calendar.event_repeat' ? 'none' : kind.choices[kind.choices.length - 1]!, distribution: {} }),
      many: async (kind, inputs) => {
        seen.push({ kind: kind.id, people: kind.id === 'calendar.event_guest' ? inputs.map((i) => (i as unknown as { person: { key: string } }).person.key) : undefined })
        return inputs.map(() => ({ choice: kind.choices[kind.choices.length - 1]!, distribution: {} }))
      },
    }
    const list = createCalendarTools({
      deps: async () => f.deps,
      agentPerson: async () => null,
      eventDecide: decide,
      contacts: async () => [{ name: 'Carla', email: 'carla@acme.test' }],
      now: () => new Date('2026-11-15T08:00:00Z'),
    })
    return list.find((t) => t.name === 'calendar.event_parse')!
  }

  it('parses as the person: colleagues but not themselves, and their contacts, are the guest candidates; saves nothing', async () => {
    const seen: Array<{ kind: string; people?: string[] }> = []
    const out = (await parseTool(seen).handler(humanCtx('ana'), { text: 'lunch at 2', time_zone: 'Europe/Berlin' })) as { event: { startTime: string; endTime: string } }
    expect(out.event).toMatchObject({ startTime: '14:00', endTime: '15:00' })
    const people = seen.filter((s) => s.kind === 'calendar.event_guest').flatMap((s) => s.people ?? [])
    expect(people).not.toContain('member:ana')
    expect(people).toContain('contact:carla@acme.test')
    expect(people.some((p) => p.startsWith('member:'))).toBe(true)
  })

  it('privacy mode on: hidden colleagues are no guest candidates; the shown ones are, by name, never by email', async () => {
    const seen: Array<{ kind: string; people?: string[] }> = []
    const labels: string[] = []
    const f = fixture()
    f.setPrivacy(true, ['olga'])
    const tool = createCalendarTools({
      deps: async () => f.deps,
      agentPerson: async () => null,
      eventDecide: {
        one: async (kind) => ({ choice: kind.choices.includes('unsaid') ? 'unsaid' : kind.choices[kind.choices.length - 1]!, distribution: {} }),
        many: async (kind, inputs) => {
          if (kind.id === 'calendar.event_guest') {
            const people = inputs.map((i) => (i as unknown as { person: { key: string; label: string } }).person)
            seen.push({ kind: kind.id, people: people.map((p) => p.key) })
            labels.push(...people.map((p) => p.label))
          }
          return inputs.map(() => ({ choice: kind.choices[kind.choices.length - 1]!, distribution: {} }))
        },
      },
      contacts: async () => [],
      now: () => new Date('2026-11-15T08:00:00Z'),
    }).find((t) => t.name === 'calendar.event_parse')!
    await tool.handler(humanCtx('ana'), { text: 'lunch at 2', time_zone: 'Europe/Berlin' })
    expect(seen.flatMap((s) => s.people ?? [])).toEqual(['member:olga'])
    expect(labels).toEqual(['Olga Owner (a colleague)'])
  })

  it('an agent that is no person has no calendar to describe an event for', async () => {
    await expect(parseTool([]).handler(agentCtx, { text: 'lunch', time_zone: 'Europe/Berlin' })).rejects.toThrow(/Only a person/)
  })

  it('a refusal reads in the caller’s language: the agent the company’s (German here)', async () => {
    bindTestReaderLocale('en', { company: 'de' })
    try {
      await expect(parseTool([]).handler(agentCtx, { text: 'lunch', time_zone: 'Europe/Berlin' })).rejects.toThrow(
        'Nur eine Person (oder ein Agent, der für sie handelt) beschreibt einen Termin: Er wird für ihren Kalender gelesen.',
      )
    } finally {
      bindTestReaderLocale('en')
    }
  })

  it('is a read: in the tool names, not approval-gated', () => {
    expect(CALENDAR_TOOL_NAMES).toContain('calendar.event_parse')
    expect(CALENDAR_WRITE_TOOLS as readonly string[]).not.toContain('calendar.event_parse')
  })
})
