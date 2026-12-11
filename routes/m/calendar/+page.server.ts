import { redirect } from '@sveltejs/kit'
import type { Actions, PageServerLoad } from '$lib/module-kit/types'
import { CalendarError } from '../../../errors'
import { addCall, removeCall } from '../../../event-calls'
import { eventFormInput, todayIn } from '../../../form'
import {
  calendarAction,
  calendarLoad,
  liveCalendarDeps,
  personActor,
} from '../../../http'
import {
  acceptProposal,
  dismissProposal,
  openProposals,
} from '../../../proposals'
import { reminderMinutes, setReminderMinutes } from '../../../reminders'
import {
  canSetWorkDays,
  defaultVisibility,
  deleteEvent,
  freeBusy,
  listCalendar,
  setDefaultVisibility,
  setShowColleagues,
  setShowWeekNumbers,
  showColleagues,
  setWeekView,
  setWorkDays,
  showWeekNumbers,
  weekView,
  workDays,
} from '../../../service'
import { eventToolFields } from '../../../tools'
import { parseDay } from '../../../time'
import {
  daysOn,
  leftOut,
  parseView,
  viewDays,
  viewHeading,
  viewRange,
} from '../../../ui/layout'

/**
 * /m/calendar (plan/calendar.md K2): the person's own calendar by day, week
 * (the default; the company's work days, or all seven days) or month in their time zone (?view=, ?date=), the dialog's
 * create / change / delete, their default visibility, and colleagues'
 * availability for the people picked (?with=, free/busy only).
 * K7: the appointments found in the person's mail, to accept, edit (the
 * dialog, opened with ?proposal=<id> from the mail) or dismiss.
 * K3: the person's reminder setting, and a video call on an event (add,
 * remove, or with a new event; Join is a link to the call).
 */

async function liveSyncDeps() {
  const { syncDeps } = await import('../../../sync/live')
  return syncDeps()
}

async function liveProposalDeps() {
  const { proposalDeps } = await import('../../../mail-live')
  return proposalDeps()
}

const zoneList = (): string[] =>
  [...Intl.supportedValuesOf('timeZone'), 'UTC'].filter((z, i, all) => all.indexOf(z) === i)

export const load = (async ({ locals, url }) => {
  const actor = personActor(locals.user)
  return calendarLoad('Opening the calendar', async () => {
    const d = await liveCalendarDeps()
    const { timeZoneFor } = await import('../../../live')
    const timeZone = await timeZoneFor(actor.userId)
    let view
    try {
      view = parseView(url.searchParams.get('view'))
    } catch (err) {
      throw new CalendarError('invalid', err instanceof Error ? err.message : String(err))
    }
    const today = todayIn(timeZone)
    const rawDate = url.searchParams.get('date')
    if (rawDate !== null && !parseDay(rawDate))
      throw new CalendarError(
        'invalid',
        `date must be a day (YYYY-MM-DD), got ${JSON.stringify(rawDate)}`,
      )
    const date = rawDate ?? today
    const range = viewRange(view, date, timeZone)
    // Availability: the day, or the week (a month view shows the week of its date).
    const availabilityDays = view === 'month' ? viewDays('week', date) : range.days
    const availabilityRange = viewRange(view === 'month' ? 'week' : view, date, timeZone)
    const selected = [...new Set(url.searchParams.getAll('with'))]
    const sync = await liveSyncDeps()
    const { listConnections, providerStatus } = await import('../../../sync/connections')
    const [connections, proposals, occurrences, members, visibility, weekNumbers, reminder, week, companyDays, adminDays, colleagues, people] = await Promise.all([
      listConnections(sync, actor.userId),
      openProposals(await liveProposalDeps(), actor),
      listCalendar(d, actor, { from: range.from.toISOString(), to: range.to.toISOString() }),
      d.members(),
      defaultVisibility(d, actor),
      showWeekNumbers(d, actor),
      reminderMinutes(d, actor),
      weekView(d, actor),
      workDays(d),
      canSetWorkDays(d, actor),
      showColleagues(d, actor),
      selected.length === 0
        ? Promise.resolve([])
        : freeBusy(d, actor, {
            memberIds: selected,
            from: availabilityRange.from.toISOString(),
            to: availabilityRange.to.toISOString(),
          }),
    ])
    // The whole week is read either way: what the work week leaves out is counted, never lost unnoticed.
    const days = view === 'week' && week === 'work' ? daysOn(range.days, companyDays) : range.days
    return {
      view,
      date,
      today,
      heading: viewHeading(view, date, days),
      days,
      week,
      workDays: companyDays,
      canSetWorkDays: adminDays,
      leftOut: leftOut(occurrences, range.days, days, timeZone),
      timeZone,
      occurrences,
      members: members
        .filter((m) => m.id !== actor.userId)
        .map((m) => ({ id: m.id, name: m.name || m.email })),
      defaultVisibility: visibility,
      weekNumbers,
      showColleagues: colleagues,
      reminderMinutes: reminder,
      // Google / Microsoft sync (K5/K6): calendar.connections_list.
      sync: { connections, providers: await providerStatus(sync), connected: url.searchParams.get('connected') },
      timeZones: zoneList(),
      availability: { selected, days: availabilityDays, people },
      proposals,
      editProposal: editProposalOf(proposals, url.searchParams.get('proposal')),
    }
  })
}) satisfies PageServerLoad

/** ?proposal=<id> (Edit from the mail): one of the person's open proposals, else 404. */
function editProposalOf(proposals: Array<{ id: string }>, id: string | null): string | null {
  if (id === null) return null
  if (!proposals.some((p) => p.id === id))
    throw new CalendarError(
      'not_found',
      'This appointment is no longer open: it was accepted or dismissed.',
    )
  return id
}

/**
 * A calendar registry tool as the signed-in person (the app is a client of the registry, like
 * `ee` and the agent). A refused input comes back as the dialog's own error.
 */
async function asPerson(actor: { userId: string }, tool: string, input: Record<string, unknown>): Promise<unknown> {
  const [{ randomUUID }, { appKernel }, { getUserRole, kernelRolesFor }, { KernelError }] = await Promise.all([
    import('node:crypto'),
    import('$lib/server/boot'),
    import('$lib/server/auth/user-role'),
    import('$lib/kernel/errors'),
  ])
  const role = await getUserRole(actor.userId)
  if (!role) throw new CalendarError('forbidden', 'Only a member of this company changes its calendar.')
  const kernel = await appKernel()
  try {
    return await kernel.registry.execute(tool, input, {
      principal: { id: actor.userId, kind: 'human', roles: kernelRolesFor(role) },
      requestId: randomUUID(),
    })
  } catch (err) {
    if (err instanceof KernelError && err.code === 'invalid_input')
      throw new CalendarError('invalid', err.message, { cause: err })
    throw err
  }
}

const text = (form: FormData, key: string): string => {
  const v = form.get(key)
  return typeof v === 'string' ? v : ''
}

export const actions = {
  /**
   * "Describe the event" in the dialog (wish baf740d2): calendar.event_parse as the person — the
   * same registry tool the agent and `ee` use; it saves nothing, the dialog fills in from it.
   */
  parse: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction('parse', 'Filling in an event from a description', async () => {
      const out = (await asPerson(actor, 'calendar.event_parse', {
        text: text(form, 'text'),
        time_zone: text(form, 'timeZone'),
      })) as { event: import('../../../event-parse').ParsedEvent }
      return { action: 'parse' as const, ok: true, parsed: out.event }
    })
  },
  /** The dialog's Save: a new event, a whole event or series, or one instance of a series. */
  save: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction('save', 'Saving an event in the calendar', async () => {
      const { id, occurrenceStart, proposalId, withCall, callLink, input } = eventFormInput(form)
      // An appointment from mail, edited: Save accepts it (the event + the invitation).
      if (proposalId !== null) {
        const out = await acceptProposal(await liveProposalDeps(), actor, proposalId, input)
        return { action: 'save' as const, ok: true, invited: out.invited }
      }
      // The same registry tools `ee` and the agent use (saving your own event never waits for approval).
      const fields = eventToolFields(input)
      if (id === null)
        await asPerson(actor, 'calendar.create_event', {
          ...fields,
          ...(withCall ? { with_call: true, ...(callLink ? { call_link: callLink } : {}) } : {}),
        })
      else
        await asPerson(actor, 'calendar.update_event', {
          id,
          ...fields,
          ...(occurrenceStart ? { occurrence_start: occurrenceStart } : {}),
        })
      return { action: 'save' as const, ok: true }
    })
  },
  /** The dialog's Delete: the event (a whole series), or one instance with occurrenceStart. */
  delete: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction('delete', 'Deleting an event in the calendar', async () => {
      const occurrenceStart = text(form, 'occurrenceStart')
      await deleteEvent(
        await liveCalendarDeps(),
        actor,
        text(form, 'id'),
        occurrenceStart ? { occurrenceStart } : {},
      )
      return { action: 'delete' as const, ok: true }
    })
  },
  /** An appointment from mail as found: the event + the invitation. */
  acceptProposal: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction(
      'acceptProposal',
      'Accepting an appointment found in a mail',
      async () => {
        const out = await acceptProposal(await liveProposalDeps(), actor, text(form, 'proposalId'))
        return { action: 'acceptProposal' as const, ok: true, invited: out.invited }
      },
    )
  },
  dismissProposal: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction(
      'dismissProposal',
      'Dismissing an appointment found in a mail',
      async () => {
        await dismissProposal(await liveProposalDeps(), actor, text(form, 'proposalId'))
        return { action: 'dismissProposal' as const, ok: true }
      },
    )
  },
  /** What colleagues see of a new event by default. */
  preferences: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction(
      'preferences',
      'Saving the default visibility of new events',
      async () => {
        await setDefaultVisibility(await liveCalendarDeps(), actor, text(form, 'defaultVisibility'))
        return { action: 'preferences' as const, ok: true }
      },
    )
  },
  /** The reminder setting: minutes before each event, or off (K3). */
  reminder: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction('reminder', 'Saving the calendar reminder setting', async () => {
      await setReminderMinutes(await liveCalendarDeps(), actor, text(form, 'reminderMinutes'))
      return { action: 'reminder' as const, ok: true }
    })
  },
  /** Connect Google / Microsoft (calendar.connect_start): off to the provider's sign-in. */
  connectCalendar: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    const out = await calendarAction('sync', 'Connecting a calendar', async () => {
      const { connectStart } = await import('../../../sync/connections')
      return connectStart(await liveSyncDeps(), actor.userId, text(form, 'provider'))
    })
    if ('authorizationUrl' in out) redirect(303, out.authorizationUrl)
    return out
  },
  /** Sync now (calendar.sync_now). */
  syncCalendar: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction('sync', 'Syncing a connected calendar', async () => {
      const { syncNow } = await import('../../../sync/connections')
      const results = await syncNow(await liveSyncDeps(), actor.userId, text(form, 'provider'))
      const failed = results.find((r) => !r.ok)
      if (failed && !failed.ok) throw new CalendarError('upstream', failed.error)
      return { action: 'sync' as const, ok: true }
    })
  },
  /** Disconnect (calendar.disconnect): sync stops, the events stay. */
  disconnectCalendar: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction('sync', 'Disconnecting a calendar', async () => {
      const { disconnect } = await import('../../../sync/connections')
      await disconnect(await liveSyncDeps(), actor.userId, text(form, 'provider'))
      return { action: 'sync' as const, ok: true }
    })
  },
  /** The dialog's "Add a video call": booked for the event's time with its guests (K3). */
  addCall: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction('addCall', 'Adding a video call to an event', async () => {
      await addCall(await liveCalendarDeps(), actor, text(form, 'id'), {})
      return { action: 'addCall' as const, ok: true }
    })
  },
  /** The dialog's "Remove call" (the meeting itself stays booked). */
  removeCall: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction('removeCall', 'Removing the video call from an event', async () => {
      await removeCall(await liveCalendarDeps(), actor, text(form, 'id'))
      return { action: 'removeCall' as const, ok: true }
    })
  },
  /** The "Full week" switch, and the hint about events on days not shown: the work days or all seven. */
  weekView: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction('weekView', 'Switching between the work week and the full week', async () => {
      await setWeekView(await liveCalendarDeps(), actor, text(form, 'week'))
      return { action: 'weekView' as const, ok: true }
    })
  },
  /** The company's work days (owner and admins). */
  workDays: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction('workDays', 'Saving the company’s work days', async () => {
      await setWorkDays(await liveCalendarDeps(), actor, form.getAll('day'))
      return { action: 'workDays' as const, ok: true }
    })
  },
  /** The "Colleagues' events" switch (cerberus d08fe8dc): on or off. */
  showColleagues: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction('showColleagues', 'Switching colleagues’ events in the calendar', async () => {
      await setShowColleagues(await liveCalendarDeps(), actor, text(form, 'showColleagues'))
      return { action: 'showColleagues' as const, ok: true }
    })
  },
  /** The "Week numbers" switch by the view picker (Contribute 9ae58a4e): on or off. */
  weekNumbers: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction('weekNumbers', 'Switching week numbers in the calendar', async () => {
      await setShowWeekNumbers(await liveCalendarDeps(), actor, text(form, 'weekNumbers'))
      return { action: 'weekNumbers' as const, ok: true }
    })
  },
} satisfies Actions
