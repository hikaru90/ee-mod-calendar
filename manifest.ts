import type { OfficialModuleManifestFull } from 'eigen-sdk/official'

export const CALENDAR_MODULE_ID = 'calendar'

/** Every write; all but saving one's own event wait on the company's approval mode (CALENDAR_GATED_TOOLS). */
export const CALENDAR_WRITE_TOOLS = [
  'calendar.create_event',
  'calendar.update_event',
  'calendar.delete_event',
  'calendar.accept_proposal',
  'calendar.dismiss_proposal',
  'calendar.set_default_visibility',
  'calendar.set_week_view',
  'calendar.set_show_colleagues',
  'calendar.set_work_days',
  'calendar.set_reminder',
  'calendar.add_call',
  'calendar.invite_to_call',
  'calendar.create_booking_page',
  'calendar.update_booking_page',
  'calendar.remove_call',
  'calendar.respond',
] as const

/**
 * Saving your own event (new or changed, with or without a call) never waits for approval:
 * the app's Save doesn't, so `ee` and the assistant acting as the person don't either
 * (owner, 2026-12-11). Deleting, accepting/dismissing invitations, booking pages, calls on
 * events and the settings still wait on the approval mode. Answering an invitation from a colleague
 * (calendar.respond: Accept / Maybe / Decline) is the person's own answer, like Save: it doesn't wait.
 */
export const CALENDAR_UNGATED_SAVE_TOOLS = ['calendar.create_event', 'calendar.update_event', 'calendar.respond'] as const
const CALENDAR_GATED_WRITE_TOOLS = CALENDAR_WRITE_TOOLS.filter(
  (name) => !(CALENDAR_UNGATED_SAVE_TOOLS as readonly string[]).includes(name),
)

/** Google / Microsoft sync (K5/K6, sync/tools.ts): connecting and disconnecting wait on approval for the agent. */
export const CALENDAR_SYNC_GATED_TOOLS = ['calendar.connect_start', 'calendar.disconnect'] as const
export const CALENDAR_SYNC_TOOLS = ['calendar.connections_list', 'calendar.connect_start', 'calendar.sync_now', 'calendar.disconnect'] as const

export const CALENDAR_TOOL_NAMES = [
  'calendar.list',
  'calendar.free_busy',
  'calendar.proposals',
  'calendar.settings_get',
  'calendar.booking_pages',
  'calendar.bookings',
  'calendar.event_parse',
  'calendar.call_notes',
  ...CALENDAR_WRITE_TOOLS,
  ...CALENDAR_SYNC_TOOLS,
] as const

/**
 * Calendar (plan/calendar.md): each member's own calendar — events, recurring
 * series, guests — and colleagues' availability. Colleagues see the title of
 * a company-visible event, "Busy" for a busy one and "Out of office" for a
 * private one; the owner and admins see no more. An official plugin (seeded
 * on once; Settings → Plugins switches it off); the people's surface is
 * /m/calendar, the agent's is these tools. An official module (plan/phase-module-releases.md §10): the core
 * loads it from its bundle (official.ts), so its gate and seeding are data here.
 */
export const calendarManifest: OfficialModuleManifestFull = {
  id: CALENDAR_MODULE_ID,
  name: 'Calendar',
  version: '0.1.0',
  description:
    'Your appointments by day, week and month, and when colleagues are free — busy, out of office or in a company meeting.',
  tools: [...CALENDAR_TOOL_NAMES],
  approvalGated: [...CALENDAR_GATED_WRITE_TOOLS, ...CALENDAR_SYNC_GATED_TOOLS],
  system: true,
  permissions: { roles: ['admin', 'agent'] },
}
