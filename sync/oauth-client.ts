import type { ModuleOAuthClientKept, ModuleOAuthKept } from 'eigen-sdk/official'
import { CALENDAR_MODULE_ID } from '../manifest'
import { calendarOAuthDeclaration } from './oauth'

/**
 * Calendar's client of the host OAuth service (plan/phase-seo-modules.md S5). `official.ts` binds it
 * from the module context (`oauthKeptOf(ctx)`: calendar keeps its registered callback URLs) on every load, before anything can use it; the lazy sync code
 * (live.ts, the callback route) reads it here.
 */

let client: ModuleOAuthClientKept | null = null

export function bindCalendarOAuth(oauth: Pick<ModuleOAuthKept, 'client'>): void {
  client = oauth.client(
    CALENDAR_MODULE_ID,
    calendarOAuthDeclaration(async (grant) => {
      const [{ syncDeps }, { connectionFromGrant }] = await Promise.all([import('./live'), import('./connections')])
      await connectionFromGrant(await syncDeps(), grant)
    }),
  )
}

export function calendarOAuth(): ModuleOAuthClientKept {
  if (!client) throw new Error('calendar: the host OAuth client is not bound (official.ts binds it from oauthKeptOf(ctx) when the module loads)')
  return client
}
