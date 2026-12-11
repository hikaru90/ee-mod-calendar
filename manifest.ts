import type { OfficialModuleManifestFull } from 'eigen-sdk/official'

export const CALENDAR_MODULE_ID = 'calendar'

/** The agent's writes wait on the company's approval mode (the manifest's approvalGated). */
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
] as const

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
  approvalGated: [...CALENDAR_WRITE_TOOLS, ...CALENDAR_SYNC_GATED_TOOLS],
  system: true,
  permissions: { roles: ['admin', 'agent'] },
}
