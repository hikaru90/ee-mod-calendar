import type { Actor } from '../service'
import { z } from 'zod'
import type { ToolDescriptor } from 'eigen-sdk/official'
import { CalendarError } from '../errors'
import { CALENDAR_MODULE_ID } from '../manifest'
import { connectStart, disconnect, listConnections, providerStatus, syncNow, type ConnectionsDeps } from './connections'
import { SYNC_PROVIDERS } from './oauth'

/**
 * calendar.* sync tools (K5/K6): the person's own Google / Microsoft calendar connections. The
 * /m/calendar settings are a client of exactly these. Only a person has a calendar to connect: an
 * agent principal that is no person is refused.
 */

const provider = z.enum(SYNC_PROVIDERS).describe('google (Google Calendar) or microsoft (Microsoft 365 / Outlook)')
const providerInput = z.object({ provider }).strict()
const syncNowInput = z.object({ provider: provider.optional().describe('one provider; leave out for all connected calendars') }).strict()
const none = z.object({}).strict()

export function createCalendarSyncTools(opts: {
  deps: () => Promise<ConnectionsDeps>
  actorOf: (ctx: Parameters<ToolDescriptor['handler']>[0]) => Promise<Actor>
}): ToolDescriptor[] {
  async function person(ctx: Parameters<ToolDescriptor['handler']>[0]): Promise<string> {
    const a = await opts.actorOf(ctx)
    if (a.kind !== 'user') throw new CalendarError('forbidden', 'Only a person has a calendar to connect: this agent acts for no one.')
    return a.userId
  }
  const roles = { roles: ['admin', 'member', 'agent'] as Array<'admin' | 'member' | 'agent'> }
  return [
    {
      name: 'calendar.connections_list',
      module: CALENDAR_MODULE_ID,
      summary:
        'The Google / Microsoft calendars the person you work for has connected: provider, account, status, last sync and the last error; plus per provider whether the company has set up its OAuth app (and which settings are missing).',
      auditClass: 'read',
      inputSchema: none,
      permission: roles,
      handler: async (ctx, input) => {
        none.parse(input)
        const d = await opts.deps()
        return { connections: await listConnections(d, await person(ctx)), providers: await providerStatus(d) }
      },
    },
    {
      name: 'calendar.connect_start',
      module: CALENDAR_MODULE_ID,
      summary:
        'Start connecting the person’s Google Calendar or Microsoft 365 / Outlook calendar (two-way sync): returns the sign-in URL they open to allow access (valid 10 minutes). Fails with "not configured" while the company has not set up that provider’s OAuth app.',
      auditClass: 'mutate',
      approvalRisk: 'external',
      activity: (input: { provider?: string }) => `Started connecting a ${input.provider ?? ''} calendar`.trim(),
      inputSchema: providerInput,
      permission: roles,
      handler: async (ctx, input) => connectStart(await opts.deps(), await person(ctx), providerInput.parse(input).provider),
    },
    {
      name: 'calendar.sync_now',
      module: CALENDAR_MODULE_ID,
      summary: 'Sync the person’s connected Google / Microsoft calendar now (push local changes, pull theirs) instead of waiting for the next pass (every few minutes).',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { provider?: string }) => `Synced ${input.provider ?? 'the connected'} calendar`,
      inputSchema: syncNowInput,
      permission: roles,
      handler: async (ctx, input) => ({ results: await syncNow(await opts.deps(), await person(ctx), syncNowInput.parse(input).provider) }),
    },
    {
      name: 'calendar.disconnect',
      module: CALENDAR_MODULE_ID,
      summary: 'Disconnect the person’s Google / Microsoft calendar: sync stops, the stored access is deleted, the events stay in their calendar as local copies.',
      auditClass: 'mutate',
      approvalRisk: 'internal',
      activity: (input: { provider?: string }) => `Disconnected the ${input.provider ?? ''} calendar`,
      inputSchema: providerInput,
      permission: roles,
      handler: async (ctx, input) => disconnect(await opts.deps(), await person(ctx), providerInput.parse(input).provider),
    },
  ]
}
