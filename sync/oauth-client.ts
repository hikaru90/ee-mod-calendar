import type { HostOAuth, OAuthClient } from '$lib/server/oauth'
import { CALENDAR_MODULE_ID } from '../manifest'
import { calendarOAuthDeclaration } from './oauth'

/**
 * Calendar's client of the host OAuth service (plan/phase-seo-modules.md S5). `official.ts` binds it
 * from the module context (`ctx.oauth`) on every load, before anything can use it; the lazy sync code
 * (live.ts, the callback route) reads it here.
 */

let client: OAuthClient | null = null

export function bindCalendarOAuth(oauth: Pick<HostOAuth, 'client'>): void {
  client = oauth.client(
    CALENDAR_MODULE_ID,
    calendarOAuthDeclaration(async (grant) => {
      const [{ syncDeps }, { connectionFromGrant }] = await Promise.all([import('./live'), import('./connections')])
      await connectionFromGrant(await syncDeps(), grant)
    }),
  )
}

export function calendarOAuth(): OAuthClient {
  if (!client) throw new Error('calendar: the host OAuth client is not bound (official.ts binds it from ctx.oauth when the module loads)')
  return client
}
