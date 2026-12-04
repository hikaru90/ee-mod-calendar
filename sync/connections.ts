import { randomUUID } from 'node:crypto'
import type { CoreEventType } from '$lib/kernel/event-catalog'
import { CalendarError } from '../errors'
import { configOf, syncConnection, type ConnectionPass, type SyncDeps } from './engine'
import {
  PROVIDER_LABEL,
  PROVIDER_SETTINGS,
  SYNC_PROVIDERS,
  authorizationUrl,
  emailFromIdToken,
  exchangeCode,
  newPkce,
  newState,
  parseProvider,
  type SyncProvider,
} from './oauth'
import { graphAccountEmail } from './providers'

/**
 * A member's calendar connections (plan/calendar.md §6): connect (OAuth start → callback),
 * list, disconnect, sync now. Only the member themselves: nobody connects, sees or removes another
 * person's calendar (owner and admins included). Kernel events carry ids only.
 */

export const STATE_TTL_MS = 10 * 60_000

export type ConnectionsDeps = SyncDeps & {
  audit: (event: { type: CoreEventType; principalId: string; payload: Record<string, unknown> }) => Promise<void>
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

export function providerStatus(env: Record<string, string | undefined>): ProviderStatus[] {
  return SYNC_PROVIDERS.map((p) => {
    const missing = PROVIDER_SETTINGS[p].filter((k) => !env[k]?.trim())
    return { provider: p, label: PROVIDER_LABEL[p], configured: missing.length === 0, missing }
  })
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

/** Starts a connect: the URL the person opens to allow access (valid STATE_TTL_MS). */
export async function connectStart(d: SyncDeps, memberId: string, rawProvider: unknown): Promise<{ provider: SyncProvider; authorizationUrl: string; expiresAt: string }> {
  const provider = parseProvider(rawProvider)
  const cfg = configOf(d, provider)
  const { verifier, challenge } = newPkce()
  const state = newState()
  const expiresAt = new Date(nowOf(d).getTime() + STATE_TTL_MS)
  await d.store.putState({ state, memberId, provider, codeVerifier: verifier, expiresAt })
  return { provider, authorizationUrl: authorizationUrl(cfg, state, challenge), expiresAt: expiresAt.toISOString() }
}

/**
 * The callback: the state names the member and provider (one use, ten minutes), the code becomes
 * tokens, sealed on the member's connection (a reconnect replaces the tokens and starts the read
 * over). `signedInAs` must be that member when the browser has a session (a link opened by another
 * signed-in person must not connect their calendar to someone else's account).
 */
export async function completeConnect(
  d: ConnectionsDeps,
  input: { provider: unknown; state: unknown; code: unknown; signedInAs: string | null },
): Promise<{ memberId: string; connection: ConnectionDto }> {
  const provider = parseProvider(input.provider)
  if (typeof input.state !== 'string' || !input.state) throw new CalendarError('invalid', 'The sign-in answer has no state: start Connect again.')
  if (typeof input.code !== 'string' || !input.code) throw new CalendarError('invalid', 'The sign-in answer has no code: start Connect again.')
  const at = nowOf(d)
  const st = await d.store.takeState(input.state, at)
  if (!st || st.provider !== provider) throw new CalendarError('invalid', 'This connect link expired or was used already: start Connect again.')
  if (input.signedInAs !== null && input.signedInAs !== st.memberId) {
    throw new CalendarError('forbidden', 'This connect was started by someone else: sign in as that person, or start Connect yourself.')
  }
  const cfg = configOf(d, provider)
  const tokens = await exchangeCode(cfg, input.code, st.codeVerifier, d.fetch, at)
  const accountEmail = provider === 'google' ? emailFromIdToken(tokens.idToken) : await graphAccountEmail(tokens.accessToken, d.fetch)
  const existing = (await d.store.connectionsOf(st.memberId)).find((c) => c.provider === provider)
  const id = existing?.id ?? (d.newId ? d.newId() : randomUUID())
  await d.store.saveConnection({
    id,
    memberId: st.memberId,
    provider,
    accountEmail,
    refreshTokenSealed: d.seal.seal(tokens.refreshToken, id, 'refresh'),
    accessTokenSealed: d.seal.seal(tokens.accessToken, id, 'access'),
    accessExpiresAt: tokens.expiresAt,
    syncCursor: null,
    status: 'active',
    lastSyncAt: null,
    lastError: null,
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
  })
  await d.audit({ type: 'calendar.sync_connected', principalId: st.memberId, payload: { id, provider, reconnect: existing !== undefined } })
  const connection = (await listConnections(d, st.memberId)).find((c) => c.id === id)!
  return { memberId: st.memberId, connection }
}

async function own(d: SyncDeps, memberId: string, rawProvider: unknown) {
  const provider = parseProvider(rawProvider)
  const c = (await d.store.connectionsOf(memberId)).find((x) => x.provider === provider)
  if (!c) throw new CalendarError('not_found', `No ${PROVIDER_LABEL[provider]} is connected.`)
  return c
}

/** Stops sync; the events stay in the calendar as local copies. Tokens are deleted with the row. */
export async function disconnect(d: ConnectionsDeps, memberId: string, rawProvider: unknown): Promise<{ provider: SyncProvider; disconnected: true }> {
  const c = await own(d, memberId, rawProvider)
  await d.store.deleteConnection(c.id)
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
  if (targets.length === 0) throw new CalendarError('not_found', 'No Google or Microsoft calendar is connected.')
  const out = []
  for (const c of targets) {
    try {
      out.push({ provider: c.provider, ok: true as const, pass: await syncConnection(d, c) })
    } catch (err) {
      out.push({ provider: c.provider, ok: false as const, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return out
}
