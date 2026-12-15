import type { AttendeeRow, EventRow } from '../store'
import type { AttendeeRole, Rsvp } from '../types'
import type { SyncProvider } from './oauth'

/**
 * A member's connected calendar (calendar_connections). Its tokens are the host OAuth service's
 * (oauth_grants, plan/phase-seo-modules.md S5); the token columns hold only what calendar sealed
 * itself before that, moved into the host by `importLegacyTokens` (null for connections made since).
 */
export type ConnectionRow = {
  id: string
  memberId: string
  provider: SyncProvider
  accountEmail: string | null
  refreshTokenSealed: string | null
  accessTokenSealed: string | null
  accessExpiresAt: Date | null
  /** JSON of the provider cursor (providers.ts Cursor), null = never read / start over. */
  syncCursor: string | null
  status: 'active' | 'error'
  lastSyncAt: Date | null
  lastError: string | null
  /**
   * The one full read that fills in guests and organisers of events synced before Calendar read
   * them (module migration 0001): `pending` = start it on the next pass, `reading` = under way
   * (every pulled copy is applied, also one whose etag is held), null = done or never needed.
   */
  guestsResync: 'pending' | 'reading' | null
  createdAt: Date
  updatedAt: Date
}

export type ConnectionPatch = Partial<
  Pick<
    ConnectionRow,
    'accountEmail' | 'refreshTokenSealed' | 'accessTokenSealed' | 'accessExpiresAt' | 'syncCursor' | 'status' | 'lastSyncAt' | 'lastError' | 'guestsResync'
  >
> & { updatedAt: Date }

export type OAuthStateRow = { state: string; memberId: string; provider: SyncProvider; codeVerifier: string; expiresAt: Date }

export type OutboxRow = {
  id: string
  connectionId: string
  eventId: string
  op: 'upsert' | 'delete'
  /** For a delete: the provider's id and etag (the local row is gone). */
  externalId: string | null
  etag: string | null
  createdAt: Date
}

/** The sync columns of an event (migration 0235). */
export type SyncFields = {
  syncConnectionId: string | null
  syncExternalId: string | null
  syncEtag: string | null
  syncRemoteUpdatedAt: Date | null
}

export type SyncedEventRow = EventRow & Partial<SyncFields>

export type SyncEventPatch = Partial<
  Pick<
    EventRow,
    'title' | 'notes' | 'startsAt' | 'endsAt' | 'timeZone' | 'allDay' | 'location' | 'visibility' | 'status' | 'etag' | 'syncOrganizer' | 'syncIcalUid' | 'syncOwnerRsvp'
  > &
    SyncFields
> & { updatedAt?: Date }

/** A guest as the provider lists them (an address outside the owner, lower case): stored as a guest of origin `sync`. */
export type PulledGuest = { email: string; name: string | null; role: AttendeeRole; rsvp: Rsvp }

/**
 * The pulled guests an event keeps (pure; both stores): the provider's list without the addresses
 * the owner added here themselves (their own guest row stays as it is), each address once.
 */
export function pulledGuestsToKeep(current: readonly Pick<AttendeeRow, 'email' | 'origin'>[], guests: readonly PulledGuest[]): PulledGuest[] {
  const local = new Set(current.filter((g) => g.origin === 'local' && g.email !== null).map((g) => g.email!))
  const seen = new Set<string>()
  const out: PulledGuest[] = []
  for (const g of guests) {
    if (local.has(g.email) || seen.has(g.email)) continue
    seen.add(g.email)
    out.push(g)
  }
  return out
}

/** Whether an event's stored pulled guests are already these (address, name, role, answer; any order). */
export function samePulledGuests(stored: readonly Pick<AttendeeRow, 'email' | 'name' | 'role' | 'rsvp' | 'origin'>[], next: readonly PulledGuest[]): boolean {
  const key = (g: { email: string | null; name: string | null; role: string; rsvp: string }) => JSON.stringify([g.email, g.name, g.role, g.rsvp])
  const a = stored.filter((g) => g.origin === 'sync').map(key).sort()
  const b = next.map(key).sort()
  return a.length === b.length && a.every((k, i) => k === b[i])
}

export type SyncStore = {
  connectionsOf(memberId: string): Promise<ConnectionRow[]>
  connection(id: string): Promise<ConnectionRow | null>
  /** Connections that still carry tokens calendar sealed itself (before the host OAuth service). */
  connectionsWithLegacyTokens(): Promise<ConnectionRow[]>
  /** Active connections, least recently synced first (a bounded pass takes the first `limit`). */
  dueConnections(limit: number): Promise<ConnectionRow[]>
  /** Inserts, or replaces the tokens of the member's connection to that provider (a reconnect); returns its id. */
  saveConnection(row: ConnectionRow): Promise<string>
  updateConnection(id: string, patch: ConnectionPatch): Promise<void>
  /** Removes the connection and its outbox; events keep their local copies (sync columns cleared). */
  deleteConnection(id: string): Promise<void>
  putState(row: OAuthStateRow): Promise<void>
  /** Takes (deletes) a state once; null when unknown or expired. */
  takeState(state: string, now: Date): Promise<OAuthStateRow | null>
  enqueue(row: OutboxRow): Promise<void>
  outbox(connectionId: string, limit: number): Promise<OutboxRow[]>
  dropOutbox(ids: readonly string[]): Promise<void>
  /** Pending upserts for an event (a local change not pushed yet). */
  pendingFor(connectionId: string, eventId: string): Promise<OutboxRow[]>
  eventBySync(connectionId: string, externalId: string): Promise<SyncedEventRow | null>
  getEvent(id: string): Promise<SyncedEventRow | null>
  /** A pulled event with its pulled guests (origin `sync`), together. */
  insertEvent(row: SyncedEventRow, guests: readonly PulledGuest[]): Promise<void>
  updateEvent(id: string, patch: SyncEventPatch): Promise<void>
  /**
   * Replaces the event's pulled guests with the provider's list (pulledGuestsToKeep: the guests the
   * owner added here stay as they are); false when they were these already (nothing written).
   */
  replacePulledGuests(eventId: string, guests: readonly PulledGuest[]): Promise<boolean>
  deleteEvent(id: string): Promise<void>
}

/** In-memory SyncStore for unit tests (events and their guests shared with nothing else). */
export function memorySyncStore(): SyncStore & {
  events: Map<string, SyncedEventRow>
  guests: AttendeeRow[]
  connections: Map<string, ConnectionRow>
  queue: OutboxRow[]
} {
  const events = new Map<string, SyncedEventRow>()
  const guests: AttendeeRow[] = []
  let guestIds = 0
  const pulledRows = (eventId: string, list: readonly PulledGuest[]): AttendeeRow[] =>
    list.map((g) => ({ id: `guest-${++guestIds}`, eventId, memberId: null, ...g, origin: 'sync', createdAt: new Date(0), updatedAt: new Date(0) }))
  const connections = new Map<string, ConnectionRow>()
  const states = new Map<string, OAuthStateRow>()
  let queue: OutboxRow[] = []
  return {
    events,
    guests,
    connections,
    get queue() {
      return queue
    },
    async connectionsOf(memberId) {
      return [...connections.values()].filter((c) => c.memberId === memberId).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    },
    async connection(id) {
      return connections.get(id) ?? null
    },
    async connectionsWithLegacyTokens() {
      return [...connections.values()].filter((c) => c.refreshTokenSealed !== null)
    },
    async dueConnections(limit) {
      return [...connections.values()]
        .filter((c) => c.status === 'active')
        .sort((a, b) => (a.lastSyncAt?.getTime() ?? 0) - (b.lastSyncAt?.getTime() ?? 0))
        .slice(0, limit)
    },
    async saveConnection(row) {
      const existing = [...connections.values()].find((c) => c.memberId === row.memberId && c.provider === row.provider)
      if (existing) {
        connections.set(existing.id, { ...existing, ...row, id: existing.id, createdAt: existing.createdAt })
        return existing.id
      }
      connections.set(row.id, row)
      return row.id
    },
    async updateConnection(id, patch) {
      const c = connections.get(id)
      if (!c) throw new Error(`calendar connection ${id} not found`)
      connections.set(id, { ...c, ...patch })
    },
    async deleteConnection(id) {
      connections.delete(id)
      queue = queue.filter((o) => o.connectionId !== id)
      for (const [k, e] of events) if (e.syncConnectionId === id) events.set(k, { ...e, syncConnectionId: null, syncExternalId: null, syncEtag: null, syncRemoteUpdatedAt: null })
    },
    async putState(row) {
      states.set(row.state, row)
    },
    async takeState(state, now) {
      const row = states.get(state)
      states.delete(state)
      return row && row.expiresAt > now ? row : null
    },
    async enqueue(row) {
      queue.push(row)
    },
    async outbox(connectionId, limit) {
      return queue.filter((o) => o.connectionId === connectionId).slice(0, limit)
    },
    async dropOutbox(ids) {
      const drop = new Set(ids)
      queue = queue.filter((o) => !drop.has(o.id))
    },
    async pendingFor(connectionId, eventId) {
      return queue.filter((o) => o.connectionId === connectionId && o.eventId === eventId && o.op === 'upsert')
    },
    async eventBySync(connectionId, externalId) {
      return [...events.values()].find((e) => e.syncConnectionId === connectionId && e.syncExternalId === externalId) ?? null
    },
    async getEvent(id) {
      return events.get(id) ?? null
    },
    async insertEvent(row, pulled) {
      events.set(row.id, row)
      guests.push(...pulledRows(row.id, pulledGuestsToKeep([], pulled)))
    },
    async replacePulledGuests(eventId, pulled) {
      if (!events.has(eventId)) throw new Error(`calendar event ${eventId} not found`)
      const current = guests.filter((g) => g.eventId === eventId)
      const next = pulledGuestsToKeep(current, pulled)
      if (samePulledGuests(current, next)) return false
      for (let i = guests.length - 1; i >= 0; i--) if (guests[i]!.eventId === eventId && guests[i]!.origin === 'sync') guests.splice(i, 1)
      guests.push(...pulledRows(eventId, next))
      return true
    },
    async updateEvent(id, patch) {
      const e = events.get(id)
      if (!e) throw new Error(`calendar event ${id} not found`)
      events.set(id, { ...e, ...patch })
    },
    async deleteEvent(id) {
      events.delete(id)
      for (let i = guests.length - 1; i >= 0; i--) if (guests[i]!.eventId === id) guests.splice(i, 1)
    },
  }
}
