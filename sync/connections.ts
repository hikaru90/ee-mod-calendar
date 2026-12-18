import type { TokenSeal } from './seal'
import type { CalendarEventType } from '../service'
import { personLocale, type OAuthGrant } from 'eigen-sdk/official'
import { CalendarError } from '../errors'
import { syncConnection, type ConnectionPass, type SyncDeps } from './engine'
import { LEGACY_GRANTED_SCOPES, PROVIDER_LABEL, asCalendar, parseProvider, type SyncProvider } from './oauth'

/**
 * A member's calendar connections (plan/calendar.md §6): connect (the host OAuth service's sign-in →
 * callback → `connectionFromGrant`), list, disconnect, sync now. Only the member themselves: nobody
 * connects, sees or removes another person's calendar (owner and admins included). Kernel events
 * carry ids only. The tokens are the host's (plan/phase-seo-modules.md S5): one grant per member and
 * provider, owned by Calendar.
 */

export type ConnectionsDeps = SyncDeps & {
  audit: (event: { type: CalendarEventType; principalId: string; payload: Record<string, unknown> }) => Promise<void>
}

export type ConnectionDto = {
  id: string
  provider: SyncProvider
  accountEmail: string | null
  status: 'active' | 'error'
  lastSyncAt: string | null
  lastError: string | null
  connectedAt: string
}

/** Per provider: whether the company's OAuth app is set up, and the settings it still needs. */
export type ProviderStatus = { provider: SyncProvider; label: string; configured: boolean; missing: string[] }

const nowOf = (d: SyncDeps) => (d.now ? d.now() : new Date())

export async function providerStatus(d: SyncDeps): Promise<ProviderStatus[]> {
  return (await d.oauth.providers()).map((p) => ({ provider: p.provider, label: PROVIDER_LABEL[p.provider], configured: p.configured, missing: p.missing }))
}

export async function listConnections(d: SyncDeps, memberId: string): Promise<ConnectionDto[]> {
  return (await d.store.connectionsOf(memberId)).map((c) => ({
    id: c.id,
    provider: c.provider,
    accountEmail: c.accountEmail,
    status: c.status,
    lastSyncAt: c.lastSyncAt?.toISOString() ?? null,
    lastError: c.lastError,
    connectedAt: c.createdAt.toISOString(),
  }))
}

/** Starts a connect: the URL the person opens to allow access (valid ten minutes). */
export async function connectStart(d: SyncDeps, memberId: string, rawProvider: unknown): Promise<{ provider: SyncProvider; authorizationUrl: string; expiresAt: string }> {
  const provider = parseProvider(rawProvider)
  const out = await asCalendar(() => d.oauth.start({ ownerId: memberId, provider, returnTo: `/m/calendar?connected=${provider}` }))
  return { provider, authorizationUrl: out.authorizationUrl, expiresAt: out.expiresAt.toISOString() }
}

/**
 * After the host stored a sign-in's grant (its `onConnected`): the member's connection to that
 * provider, new or replaced (a reconnect starts the read over). The tokens stay the host's.
 */
export async function connectionFromGrant(d: ConnectionsDeps, grant: OAuthGrant): Promise<ConnectionDto> {
  const provider = parseProvider(grant.provider)
  const at = nowOf(d)
  const existing = (await d.store.connectionsOf(grant.ownerId)).find((c) => c.provider === provider)
  const id = existing?.id ?? grant.id
  await d.store.saveConnection({
    id,
    memberId: grant.ownerId,
    provider,
    accountEmail: grant.accountEmail,
    refreshTokenSealed: null,
    accessTokenSealed: null,
    accessExpiresAt: null,
    syncCursor: null,
    status: 'active',
    lastSyncAt: null,
    lastError: null,
    // A reconnect starts the read over; a guest resync not finished yet starts over with it.
    guestsResync: existing?.guestsResync ? 'pending' : null,
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
  })
  await d.audit({ type: 'calendar.sync_connected', principalId: grant.ownerId, payload: { id, provider, reconnect: existing !== undefined } })
  return (await listConnections(d, grant.ownerId)).find((c) => c.id === id)!
}

/**
 * Moves the tokens calendar stored itself before the host service (calendar_connections, sealed
 * with calendar's own key) into host grants, once per connection: same id, same scopes, no
 * reconnect. The calendar columns are left as they are (an older release rolled back to still
 * reads them); a later contract migration clears them. Returns how many were moved.
 */
export async function importLegacyTokens(d: SyncDeps, legacySeal: TokenSeal): Promise<number> {
  let moved = 0
  for (const c of await d.store.connectionsWithLegacyTokens()) {
    if (await d.oauth.grant(c.memberId, c.provider)) continue
    const result = await d.oauth.importGrant({
      id: c.id,
      ownerId: c.memberId,
      provider: c.provider,
      scopes: LEGACY_GRANTED_SCOPES[c.provider],
      accountEmail: c.accountEmail,
      refreshToken: legacySeal.open(c.refreshTokenSealed!, c.id, 'refresh'),
      accessToken: c.accessTokenSealed ? legacySeal.open(c.accessTokenSealed, c.id, 'access') : null,
      accessExpiresAt: c.accessExpiresAt,
      createdAt: c.createdAt,
    })
    if (result === 'imported') moved++
  }
  return moved
}

async function own(d: SyncDeps, memberId: string, rawProvider: unknown) {
  const provider = parseProvider(rawProvider)
  const c = (await d.store.connectionsOf(memberId)).find((x) => x.provider === provider)
  if (!c) throw new CalendarError('not_found', 'calendar_err_not_connected', { provider: PROVIDER_LABEL[provider] })
  return c
}

/** Stops sync; the events stay in the calendar as local copies. Tokens are deleted with the row. */
export async function disconnect(d: ConnectionsDeps, memberId: string, rawProvider: unknown): Promise<{ provider: SyncProvider; disconnected: true }> {
  const c = await own(d, memberId, rawProvider)
  // The connection (and any pre-host tokens on it) first, so nothing is moved back on the next start.
  await d.store.deleteConnection(c.id)
  await asCalendar(() => d.oauth.disconnect(memberId, c.provider))
  await d.audit({ type: 'calendar.sync_disconnected', principalId: memberId, payload: { id: c.id, provider: c.provider } })
  return { provider: c.provider, disconnected: true }
}

/** One pass now for the member's connection(s) (one provider, or all); errors come back per provider. */
export async function syncNow(
  d: SyncDeps,
  memberId: string,
  rawProvider?: unknown,
): Promise<Array<{ provider: SyncProvider; ok: true; pass: ConnectionPass } | { provider: SyncProvider; ok: false; error: string }>> {
  const targets = rawProvider === undefined ? await d.store.connectionsOf(memberId) : [await own(d, memberId, rawProvider)]
  if (targets.length === 0) throw new CalendarError('not_found', 'calendar_err_none_connected')
  const out = []
  for (const c of targets) {
    try {
      out.push({ provider: c.provider, ok: true as const, pass: await syncConnection(d, c) })
    } catch (err) {
      out.push({ provider: c.provider, ok: false as const, error: err instanceof CalendarError ? err.sentence(await personLocale(memberId)) : err instanceof Error ? err.message : String(err) })
    }
  }
  return out
}
