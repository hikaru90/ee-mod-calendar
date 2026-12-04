import type { EventRow } from '../store'
import type { TokenSeal } from './seal'
import type { ConnectionRow, OutboxRow, SyncedEventRow, SyncStore } from './store'
import { randomUUID } from 'node:crypto'
import { oauthConfig, refreshAccess, type Fetch, type OAuthConfig, type SyncProvider } from './oauth'
import {
  CursorExpired,
  RemoteChanged,
  RemoteGone,
  providerApi,
  type Cursor,
  type OutgoingEvent,
  type ProviderApi,
  type PullContext,
  type RemoteEvent,
} from './providers'

/**
 * The sync pass (plan/calendar.md §6, K5/K6). Per connection, bounded: push the outbox (local
 * creates / changes / deletes of the member's events), then pull up to MAX_PAGES pages of the
 * provider's changes from the stored cursor. Our event ↔ theirs by (connection, external id);
 * an incoming copy whose etag we already hold is our own echo and skipped.
 *
 * Conflict rule: when both sides changed the same event, the newer change wins (local
 * `updated_at` vs the provider's last-modified), and both versions' stamps are logged
 * (`calendar.sync_conflict`, ids and times only — never titles).
 *
 * v1 scope: only events that don't repeat are pushed (a local series or one changed instance stays
 * local); repeating events from the provider arrive as their occurrences, each a plain event.
 */

export const MAX_PAGES = 5
export const MAX_OUTBOX = 50
/** Connections per pass, and how often each is pulled (polling; provider push channels are v2). */
export const PASS_CONNECTIONS = 20
export const POLL_EVERY_MS = 3 * 60_000
/** An access token is refreshed this long before it expires. */
const EXPIRY_SLACK_MS = 60_000

export type ConflictLog = {
  connectionId: string
  eventId: string | null
  externalId: string
  kept: 'local' | 'remote'
  localUpdatedAt: string | null
  remoteUpdatedAt: string | null
}

export type SyncDeps = {
  store: SyncStore
  seal: TokenSeal
  fetch: Fetch
  env: Record<string, string | undefined>
  origin: string
  /** The member's zone (all-day events from a provider carry none). */
  zoneOf: (memberId: string) => Promise<string>
  conflict: (entry: ConflictLog) => Promise<void>
  now?: () => Date
  newId?: () => string
  api?: (provider: SyncProvider) => ProviderApi
}

const nowOf = (d: SyncDeps) => (d.now ? d.now() : new Date())
const idOf = (d: SyncDeps) => (d.newId ? d.newId() : randomUUID())
const apiOf = (d: SyncDeps, p: SyncProvider) => (d.api ? d.api(p) : providerApi(p, d.fetch))

export function configOf(d: SyncDeps, p: SyncProvider): OAuthConfig {
  return oauthConfig(p, d.env, d.origin)
}

/** Which side wins: the newer change; a side without a stamp loses to one with. */
export function resolveConflict(localUpdatedAt: Date | null, remoteUpdatedAt: Date | null): 'local' | 'remote' {
  if (!remoteUpdatedAt) return 'local'
  if (!localUpdatedAt) return 'remote'
  return localUpdatedAt.getTime() > remoteUpdatedAt.getTime() ? 'local' : 'remote'
}

export function parseCursor(raw: string | null): Cursor {
  if (raw === null) return null
  const c = JSON.parse(raw) as Cursor
  if (!c || (c.kind !== 'sync' && c.kind !== 'page') || typeof c.value !== 'string') throw new Error('calendar sync: malformed stored cursor')
  return c
}

/** A valid access token for the connection (refreshed and re-sealed when due). */
export async function accessToken(d: SyncDeps, c: ConnectionRow): Promise<string> {
  const at = nowOf(d)
  if (c.accessTokenSealed && c.accessExpiresAt && c.accessExpiresAt.getTime() - EXPIRY_SLACK_MS > at.getTime()) {
    return d.seal.open(c.accessTokenSealed, c.id, 'access')
  }
  const refresh = d.seal.open(c.refreshTokenSealed, c.id, 'refresh')
  const t = await refreshAccess(configOf(d, c.provider), refresh, d.fetch, at)
  await d.store.updateConnection(c.id, {
    accessTokenSealed: d.seal.seal(t.accessToken, c.id, 'access'),
    accessExpiresAt: t.expiresAt,
    ...(t.refreshToken ? { refreshTokenSealed: d.seal.seal(t.refreshToken, c.id, 'refresh') } : {}),
    updatedAt: at,
  })
  return t.accessToken
}

const outgoing = (e: EventRow): OutgoingEvent => ({
  title: e.title,
  notes: e.notes,
  location: e.location,
  startsAt: e.startsAt,
  endsAt: e.endsAt,
  allDay: e.allDay,
  timeZone: e.timeZone,
  visibility: e.visibility,
  status: e.status,
})

/** Whether a local event is one sync pushes (v1: not a series, not a changed instance). */
export function pushable(e: EventRow): boolean {
  return e.rrule === null && e.recurrenceId === null
}

async function logConflict(d: SyncDeps, c: ConnectionRow, local: SyncedEventRow | null, externalId: string, remote: Date | null, kept: 'local' | 'remote', localAt?: Date) {
  await d.conflict({
    connectionId: c.id,
    eventId: local?.id ?? null,
    externalId,
    kept,
    localUpdatedAt: (localAt ?? local?.updatedAt)?.toISOString() ?? null,
    remoteUpdatedAt: remote?.toISOString() ?? null,
  })
}

/** Writes a provider event into the local copy (insert or overwrite). */
async function applyRemote(d: SyncDeps, c: ConnectionRow, r: RemoteEvent, local: SyncedEventRow | null): Promise<void> {
  const at = nowOf(d)
  const fields = {
    title: r.title,
    notes: r.notes,
    location: r.location,
    startsAt: r.startsAt,
    endsAt: r.endsAt,
    allDay: r.allDay,
    timeZone: r.timeZone,
    status: r.status,
    syncEtag: r.etag,
    syncRemoteUpdatedAt: r.updatedAt,
  }
  if (local) {
    // Keep the member's own visibility choice for an event they already have.
    await d.store.updateEvent(local.id, { ...fields, ...(local.source === c.provider ? { etag: r.etag } : {}), updatedAt: r.updatedAt ?? at })
    return
  }
  await d.store.insertEvent({
    id: idOf(d),
    ownerId: c.memberId,
    ...fields,
    callId: null,
    visibility: r.visibility,
    source: c.provider,
    externalId: r.externalId,
    etag: r.etag,
    rrule: null,
    exdates: [],
    recurrenceEndsAt: null,
    recurrenceId: null,
    originalStart: null,
    createdBy: `calendar-sync:${c.provider}`,
    createdAt: at,
    updatedAt: r.updatedAt ?? at,
    syncConnectionId: c.id,
    syncExternalId: r.externalId,
  })
}

async function pushOne(d: SyncDeps, c: ConnectionRow, api: ProviderApi, token: string, o: OutboxRow, ctx: PullContext): Promise<void> {
  if (o.op === 'delete') {
    if (!o.externalId) return
    try {
      await api.remove(token, o.externalId, o.etag)
    } catch (err) {
      if (!(err instanceof RemoteChanged)) throw err
      const remote = await api.get(token, o.externalId, ctx)
      if (remote && !remote.deleted && resolveConflict(o.createdAt, remote.updatedAt) === 'remote') {
        // Changed there after it was deleted here: the newer change wins, so it comes back.
        await logConflict(d, c, null, o.externalId, remote.updatedAt, 'remote', o.createdAt)
        await applyRemote(d, c, remote, null)
        return
      }
      await logConflict(d, c, null, o.externalId, remote?.updatedAt ?? null, 'local', o.createdAt)
      await api.remove(token, o.externalId, null)
    }
    return
  }
  const e = await d.store.getEvent(o.eventId)
  if (!e || !pushable(e)) return
  const write = async (externalId: string | null, etag: string | null) => {
    const r = externalId ? await api.update(token, externalId, etag, outgoing(e)) : await api.create(token, outgoing(e))
    await d.store.updateEvent(e.id, { syncConnectionId: c.id, syncExternalId: r.externalId, syncEtag: r.etag, syncRemoteUpdatedAt: r.updatedAt })
  }
  const externalId = e.syncConnectionId === c.id ? (e.syncExternalId ?? null) : null
  try {
    await write(externalId, externalId ? (e.syncEtag ?? null) : null)
  } catch (err) {
    if (err instanceof RemoteGone) {
      // Deleted there, changed here since: the local change is the newer one, so it is created again.
      await logConflict(d, c, e, externalId!, null, 'local')
      await write(null, null)
      return
    }
    if (!(err instanceof RemoteChanged)) throw err
    const remote = await api.get(token, externalId!, ctx)
    const kept = remote && !remote.deleted ? resolveConflict(e.updatedAt, remote.updatedAt) : 'local'
    await logConflict(d, c, e, externalId!, remote?.updatedAt ?? null, kept)
    if (kept === 'remote') await applyRemote(d, c, remote!, e)
    else await write(remote && !remote.deleted ? externalId : null, null)
  }
}

async function pullOne(d: SyncDeps, c: ConnectionRow, r: RemoteEvent): Promise<void> {
  const local = await d.store.eventBySync(c.id, r.externalId)
  if (local && local.syncEtag !== null && local.syncEtag === r.etag) return // our own write, echoed back
  const pending = local ? await d.store.pendingFor(c.id, local.id) : []
  if (r.deleted) {
    if (!local) return
    if (pending.length > 0) {
      const kept = resolveConflict(local.updatedAt, r.updatedAt)
      await logConflict(d, c, local, r.externalId, r.updatedAt, kept)
      if (kept === 'local') return // the push recreates it (RemoteGone → create)
    }
    await d.store.dropOutbox(pending.map((o) => o.id))
    await d.store.deleteEvent(local.id)
    return
  }
  if (local && pending.length > 0) {
    const kept = resolveConflict(local.updatedAt, r.updatedAt)
    await logConflict(d, c, local, r.externalId, r.updatedAt, kept)
    if (kept === 'local') return // our pending push overwrites theirs (no etag match → forced after the check)
    await d.store.dropOutbox(pending.map((o) => o.id))
  }
  await applyRemote(d, c, r, local)
}

export type ConnectionPass = { pushed: number; pulled: number; done: boolean }

/** One bounded pass for one connection; records last sync / the error on the connection. */
export async function syncConnection(d: SyncDeps, c: ConnectionRow): Promise<ConnectionPass> {
  const at = nowOf(d)
  try {
    const api = apiOf(d, c.provider)
    const token = await accessToken(d, c)
    const ctx: PullContext = { zone: await d.zoneOf(c.memberId), now: at }
    const box = await d.store.outbox(c.id, MAX_OUTBOX)
    for (const o of box) {
      await pushOne(d, c, api, token, o, ctx)
      await d.store.dropOutbox([o.id])
    }
    let cursor = parseCursor(c.syncCursor)
    let pulled = 0
    let done = false
    for (let page = 0; page < MAX_PAGES && !done; page += 1) {
      let result
      try {
        result = await api.pull(token, cursor, ctx)
      } catch (err) {
        if (!(err instanceof CursorExpired)) throw err
        cursor = null
        await d.store.updateConnection(c.id, { syncCursor: null, updatedAt: nowOf(d) })
        continue
      }
      for (const r of result.events) await pullOne(d, c, r)
      pulled += result.events.length
      cursor = result.next
      await d.store.updateConnection(c.id, { syncCursor: JSON.stringify(cursor), updatedAt: nowOf(d) })
      done = result.done
    }
    await d.store.updateConnection(c.id, { status: 'active', lastSyncAt: nowOf(d), lastError: null, updatedAt: nowOf(d) })
    return { pushed: box.length, pulled, done }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await d.store.updateConnection(c.id, { status: 'error', lastError: message.slice(0, 500), updatedAt: nowOf(d) })
    throw err
  }
}

export type SyncPassResult = { connections: number; failed: number }

/**
 * The background pass: the connections due (active, least recently synced, not within
 * POLL_EVERY_MS), at most PASS_CONNECTIONS. A failing connection is marked `error` (shown in
 * calendar settings, fixed by reconnecting or calendar.sync_now) and never stops the others.
 */
export async function syncDue(d: SyncDeps): Promise<SyncPassResult> {
  const at = nowOf(d)
  const due = (await d.store.dueConnections(PASS_CONNECTIONS)).filter((c) => !c.lastSyncAt || at.getTime() - c.lastSyncAt.getTime() >= POLL_EVERY_MS)
  let failed = 0
  for (const c of due) {
    try {
      await syncConnection(d, c)
    } catch (err) {
      failed += 1
      console.error('[calendar-sync] connection failed', { connectionId: c.id, provider: c.provider, message: err instanceof Error ? err.message : String(err) })
    }
  }
  return { connections: due.length, failed }
}

/**
 * The service's hook (CalendarDeps.sync): a local change of a member's event goes into the outbox
 * of the connection it is mirrored to, or — a new event — of the member's first connection.
 */
export function outboxHook(store: SyncStore, newId: () => string = randomUUID, now: () => Date = () => new Date()) {
  async function target(e: SyncedEventRow): Promise<ConnectionRow | null> {
    const mine = await store.connectionsOf(e.ownerId)
    if (e.syncConnectionId) return mine.find((c) => c.id === e.syncConnectionId) ?? null
    return mine[0] ?? null
  }
  return {
    async changed(e: SyncedEventRow): Promise<void> {
      if (!pushable(e)) return
      const c = await target(e)
      if (!c) return
      await store.enqueue({ id: newId(), connectionId: c.id, eventId: e.id, op: 'upsert', externalId: null, etag: null, createdAt: now() })
    },
    async deleted(e: SyncedEventRow): Promise<void> {
      if (!e.syncConnectionId || !e.syncExternalId) return
      const c = await target(e)
      if (!c) return
      await store.enqueue({ id: newId(), connectionId: c.id, eventId: e.id, op: 'delete', externalId: e.syncExternalId, etag: e.syncEtag ?? null, createdAt: now() })
    },
  }
}
