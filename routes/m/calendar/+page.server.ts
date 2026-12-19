import { redirect } from '@sveltejs/kit'
import { pageHost, toolErrorCode } from 'eigen-sdk/official'
import type { Actions, PageServerLoad } from 'eigen-sdk/official/ui/types'
import { CalendarError } from '../../../errors'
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
  colleagueChoices,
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

/** The address's view parameter (a name in the URL, the same in every language). */
const VIEW_PARAM = 'view'

const zoneList = (): string[] =>
  [...Intl.supportedValuesOf('timeZone'), 'UTC'].filter((z, i, all) => all.indexOf(z) === i)

export const load = (async ({ locals, url, request }) => {
  const actor = personActor(locals.user)
  return calendarLoad({ request, locals }, 'Opening the calendar', async () => {
    const d = await liveCalendarDeps()
    const { timeZoneFor } = await import('../../../live')
    const timeZone = await timeZoneFor(actor.userId)
    let view
    try {
      view = parseView(url.searchParams.get(VIEW_PARAM))
    } catch {
      throw new CalendarError('invalid', 'calendar_err_one_of', { label: VIEW_PARAM, allowed: 'day, week, month', got: JSON.stringify(url.searchParams.get(VIEW_PARAM)) })
    }
    const today = todayIn(timeZone)
    const rawDate = url.searchParams.get('date')
    if (rawDate !== null && !parseDay(rawDate))
      throw new CalendarError('invalid', 'calendar_err_view_date', { got: JSON.stringify(rawDate) })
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
      colleagueChoices(d, actor.userId),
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
      // The guest / availability picker: colleagues as privacy mode shows them (hidden people left out, no emails).
      members,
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
    throw new CalendarError('not_found', 'calendar_err_proposal_gone')
  return id
}

/**
 * A calendar registry tool as the signed-in person (the app is a client of the registry, like
 * `ee` and the agent). A refused input comes back as the dialog's own error.
 */
async function asPerson(actor: { userId: string }, tool: string, input: Record<string, unknown>): Promise<unknown> {
  const { randomUUID } = await import('node:crypto')
  const host = pageHost()
  const member = await host.member(actor.userId)
  if (!member) throw new CalendarError('forbidden', 'calendar_err_member_changes_only')
  try {
    return await host.run(tool, input, {
      principal: { id: actor.userId, kind: 'human', roles: member.roles },
      requestId: randomUUID(),
    })
  } catch (err) {
    if (toolErrorCode(err) === 'invalid_input')
      throw CalendarError.said('invalid', (err as Error).message, { cause: err })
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
    return calendarAction({ request, locals }, 'parse', 'Filling in an event from a description', async () => {
      const out = (await asPerson(actor, 'calendar.event_parse', {
        text: text(form, 'text'),
        time_zone: text(form, 'timeZone'),
      })) as { event: import('../../../event-parse').ParsedEvent }
      return { action: 'parse' as const, ok: true, parsed: out.event }
    })
  },
  /**
   * A past event's call in the dialog (wish: summaries and transcripts in the calendar): its
   * summary and transcript through calendar.call_notes as the person — Calls decides who reads what.
   */
  callNotes: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 'callNotes', 'Reading the summary of an event’s call', async () => {
      const out = (await asPerson(actor, 'calendar.call_notes', { id: text(form, 'eventId') })) as {
        notes: import('../../../event-calls').CallNotes
      }
      return { action: 'callNotes' as const, ok: true, notes: out.notes }
    })
  },
  /**
   * The dialog's guest field, as you type (owner 2026-12-19: one combo box for colleagues and
   * contacts): email.recipient_suggest as the person — the contacts they may see and the people
   * their mailboxes mailed with. The same read the mail composer, `ee` and the agent use.
   */
  people: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 'people', 'Finding guests for an event', async () => {
      const out = (await asPerson(actor, 'email.recipient_suggest', { query: text(form, 'q'), limit: 8 })) as {
        suggestions: Array<{ name: string | null; address: string; source: 'member' | 'contact' | 'history' }>
      }
      return { action: 'people' as const, ok: true, suggestions: out.suggestions }
    })
  },
  /** The dialog's Save: a new event, a whole event or series, or one instance of a series. */
  save: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 'save', 'Saving an event in the calendar', async () => {
      const { id, occurrenceStart, proposalId, withCall, hadCall, agenda, input } = eventFormInput(form)
      // An appointment from mail, edited: Save accepts it (the event + the invitation).
      if (proposalId !== null) {
        const out = await acceptProposal(await liveProposalDeps(), actor, proposalId, input)
        return { action: 'save' as const, ok: true, invited: out.invited }
      }
      // The same registry tools `ee` and the agent use (saving your own event never waits for approval).
      const fields = eventToolFields(input)
      // A new call's agenda (itinerary), booked with it (calls.schedule's agenda).
      const callAgenda =
        agenda.length > 0
          ? { agenda: agenda.map((p) => ({ title: p.title, ...(p.plannedMinutes !== null ? { planned_minutes: p.plannedMinutes } : {}) })) }
          : {}
      if (id === null) {
        await asPerson(actor, 'calendar.create_event', { ...fields, ...(withCall ? { with_call: true, ...callAgenda } : {}) })
        return { action: 'save' as const, ok: true }
      }
      // "Video call in our workspace" unticked: the call comes off first (a meeting the person set up is called off).
      if (hadCall && !withCall) await asPerson(actor, 'calendar.remove_call', { id })
      await asPerson(actor, 'calendar.update_event', {
        id,
        ...fields,
        ...(occurrenceStart ? { occurrence_start: occurrenceStart } : {}),
      })
      // Ticked on a saved event: booked for its (saved) time, guests outside get the link by email.
      if (withCall && !hadCall) await asPerson(actor, 'calendar.add_call', { id, ...callAgenda })
      return { action: 'save' as const, ok: true }
    })
  },
  /** The dialog's Delete: the event (a whole series), or one instance with occurrenceStart. */
  delete: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 'delete', 'Deleting an event in the calendar', async () => {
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
  /**
   * Accept / Maybe / Decline on an event a colleague invited the person to (wish 17cd2907):
   * calendar.respond as the person, the same registry tool `ee` and the agent use.
   */
  respond: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 'respond', 'Answering an event a colleague invited you to', async () => {
      await asPerson(actor, 'calendar.respond', { event_id: text(form, 'eventId'), response: text(form, 'response') })
      return { action: 'respond' as const, ok: true }
    })
  },
  /** An appointment from mail as found: the event + the invitation. */
  acceptProposal: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 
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
    return calendarAction({ request, locals }, 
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
    return calendarAction({ request, locals }, 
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
    return calendarAction({ request, locals }, 'reminder', 'Saving the calendar reminder setting', async () => {
      await setReminderMinutes(await liveCalendarDeps(), actor, text(form, 'reminderMinutes'))
      return { action: 'reminder' as const, ok: true }
    })
  },
  /** Connect Google / Microsoft (calendar.connect_start): off to the provider's sign-in. */
  connectCalendar: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    const out = await calendarAction({ request, locals }, 'sync', 'Connecting a calendar', async () => {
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
    return calendarAction({ request, locals }, 'sync', 'Syncing a connected calendar', async () => {
      const { syncNow } = await import('../../../sync/connections')
      const results = await syncNow(await liveSyncDeps(), actor.userId, text(form, 'provider'))
      const failed = results.find((r) => !r.ok)
      if (failed && !failed.ok) throw CalendarError.said('upstream', failed.error)
      return { action: 'sync' as const, ok: true }
    })
  },
  /** Disconnect (calendar.disconnect): sync stops, the events stay. */
  disconnectCalendar: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 'sync', 'Disconnecting a calendar', async () => {
      const { disconnect } = await import('../../../sync/connections')
      await disconnect(await liveSyncDeps(), actor.userId, text(form, 'provider'))
      return { action: 'sync' as const, ok: true }
    })
  },
  /** The "Full week" switch, and the hint about events on days not shown: the work days or all seven. */
  weekView: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 'weekView', 'Switching between the work week and the full week', async () => {
      await setWeekView(await liveCalendarDeps(), actor, text(form, 'week'))
      return { action: 'weekView' as const, ok: true }
    })
  },
  /** The company's work days (owner and admins). */
  workDays: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 'workDays', 'Saving the company’s work days', async () => {
      await setWorkDays(await liveCalendarDeps(), actor, form.getAll('day'))
      return { action: 'workDays' as const, ok: true }
    })
  },
  /** The "Colleagues' events" switch (cerberus d08fe8dc): on or off. */
  showColleagues: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 'showColleagues', 'Switching colleagues’ events in the calendar', async () => {
      await setShowColleagues(await liveCalendarDeps(), actor, text(form, 'showColleagues'))
      return { action: 'showColleagues' as const, ok: true }
    })
  },
  /** The "Week numbers" switch by the view picker (Contribute 9ae58a4e): on or off. */
  weekNumbers: async ({ locals, request }) => {
    const actor = personActor(locals.user)
    const form = await request.formData()
    return calendarAction({ request, locals }, 'weekNumbers', 'Switching week numbers in the calendar', async () => {
      await setShowWeekNumbers(await liveCalendarDeps(), actor, text(form, 'weekNumbers'))
      return { action: 'weekNumbers' as const, ok: true }
    })
  },
} satisfies Actions
