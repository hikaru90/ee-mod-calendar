/**
 * Calendar sync, the module's half (sync/connections, sync/engine, sync/providers, sync/tools): over a
 * fake of the host OAuth client (ModuleOAuthClientKept) that holds each member's access token. The
 * host's half (PKCE, the token exchange and refresh, sealing, the callback flow, client settings and
 * the former calendar setting names) is the core's (src/lib/server/oauth/service.spec.ts), and what
 * calendar declares to it is checked against the pinned bundle there (module-uses.spec.ts).
 * Ported from the core's src/lib/server/oauth/calendar-sync.spec.ts.
 */
import type { EventRow } from '../store'
import type { ModuleOAuthClientKept, OAuthGrant, OAuthImportGrant, OAuthProviderId, OAuthProviderStatus } from 'eigen-sdk/official'
import { oauthError } from 'eigen-sdk/official'
import { describe, expect, it } from 'vitest'
import { CalendarError } from '../errors'
import { connectionFromGrant, connectStart, disconnect, importLegacyTokens, listConnections, providerStatus, syncNow, type ConnectionsDeps } from './connections'
import { outboxHook, resolveConflict, syncConnection, syncDue, type ConflictLog } from './engine'
import { CALLBACK_PATH, CALENDAR_SCOPES, LEGACY_GRANTED_SCOPES, calendarOAuthDeclaration } from './oauth'
import { mapGoogleEvent, mapGraphEvent } from './providers'
import { tokenSeal, tokenSealKey } from './seal'
import { memorySyncStore, type ConnectionRow } from './store'

/** Mocked HTTP: each call is matched by a handler; unmatched calls fail the test loudly. */
type Call = { method: string; url: URL; headers: Record<string, string>; body: string }
type Handler = (c: Call) => Response | null

function fakeFetch(handlers: Handler[]) {
  const calls: Call[] = []
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]))
    const c: Call = { method: init?.method ?? 'GET', url, headers, body: typeof init?.body === 'string' ? init.body : '' }
    calls.push(c)
    for (const h of handlers) {
      const r = h(c)
      if (r) return r
    }
    throw new Error(`unexpected fetch ${c.method} ${url.href}`)
  }) as typeof fetch
  return { f, calls }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const idToken = (claims: Record<string, unknown>) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`

const NOW = new Date('2026-12-04T12:00:00Z')
const LABEL: Record<OAuthProviderId, string> = { google: 'Google', microsoft: 'Microsoft' }
const MISSING: Record<OAuthProviderId, string[]> = { google: ['GOOGLE_OAUTH_CLIENT_SECRET'], microsoft: ['MICROSOFT_OAUTH_CLIENT_ID', 'MICROSOFT_OAUTH_CLIENT_SECRET'] }

/** What the host holds per grant: the grant and its current access token, or the refusal a refresh meets. */
type HostGrant = { grant: OAuthGrant; access: string; refuse: string | null }

/**
 * The host OAuth client calendar is given, in memory: grants keyed by owner and provider, the access
 * token per grant, and the host's refusals (OAuthError codes) where the host would refuse.
 */
function fakeHostOAuth(configured: OAuthProviderId[]) {
  const grants = new Map<string, HostGrant>()
  const starts: Array<{ ownerId: string; provider: unknown; returnTo: string }> = []
  const imports: OAuthImportGrant[] = []
  const disconnects: string[] = []
  const key = (ownerId: string, provider: OAuthProviderId) => `${ownerId}:${provider}`
  const client: ModuleOAuthClientKept = {
    moduleId: 'calendar',
    providers: async () =>
      (['google', 'microsoft'] as const).map(
        (provider): OAuthProviderStatus => ({
          provider,
          label: LABEL[provider],
          configured: configured.includes(provider),
          missing: configured.includes(provider) ? [] : MISSING[provider],
          usesFormerNames: false,
          conflict: null,
          source: configured.includes(provider) ? 'server' : null,
          via: configured.includes(provider) ? 'own' : null,
          relayReason: null,
        }),
      ),
    start: async (input) => {
      starts.push(input)
      const provider = input.provider as OAuthProviderId
      if (!configured.includes(provider)) throw oauthError('not_configured', `${LABEL[provider]} sign-in is not set up yet: an admin adds it in Settings → Sign-in apps.`)
      return { provider, authorizationUrl: `https://idp.example/${provider}/authorize?n=${starts.length}`, expiresAt: new Date(NOW.getTime() + 600_000) }
    },
    grant: async (ownerId, provider) => grants.get(key(ownerId, provider))?.grant ?? null,
    accessToken: async (ownerId, provider) => {
      const g = grants.get(key(ownerId, provider))
      if (!g) throw oauthError('not_found', `No ${LABEL[provider]} sign-in is stored.`)
      if (g.refuse) throw oauthError('upstream', g.refuse)
      return g.access
    },
    disconnect: async (ownerId, provider) => {
      disconnects.push(key(ownerId, provider))
      return grants.delete(key(ownerId, provider))
    },
    importGrant: async (input) => {
      imports.push(input)
      if (grants.has(key(input.ownerId, input.provider))) return 'exists'
      const grant: OAuthGrant = { id: input.id, moduleId: 'calendar', ownerId: input.ownerId, provider: input.provider, scopes: input.scopes, accountEmail: input.accountEmail, createdAt: input.createdAt, updatedAt: NOW }
      grants.set(key(input.ownerId, input.provider), { grant, access: input.accessToken ?? 'refreshed-by-host', refuse: null })
      return 'imported'
    },
  }
  return { client, grants, starts, imports, disconnects, key }
}

function setup(opts: { configured?: OAuthProviderId[]; handlers?: Handler[]; now?: Date } = {}) {
  const store = memorySyncStore()
  const host = fakeHostOAuth(opts.configured ?? ['google', 'microsoft'])
  const { f, calls } = fakeFetch(opts.handlers ?? [])
  const conflicts: ConflictLog[] = []
  const audits: string[] = []
  let n = 0
  let clock = opts.now ?? NOW
  const deps: ConnectionsDeps = {
    store,
    oauth: host.client,
    fetch: f,
    zoneOf: async () => 'Europe/Berlin',
    conflict: async (e) => void conflicts.push(e),
    audit: async (e) => void audits.push(e.type),
    now: () => clock,
    newId: () => `id-${++n}`,
  }
  return { store, host, deps, calls, conflicts, audits, setNow: (d: Date) => (clock = d) }
}

type Setup = ReturnType<typeof setup>

/** A connected calendar: the calendar row plus the host grant holding its access. */
function connection(t: Pick<Setup, 'store' | 'host'>, over: Partial<ConnectionRow> = {}, tokens: { access?: string; refuse?: string } = {}): ConnectionRow {
  const id = over.id ?? 'conn-1'
  const row: ConnectionRow = {
    id,
    memberId: 'ana',
    provider: 'google',
    accountEmail: 'ana@gmail.com',
    refreshTokenSealed: null,
    accessTokenSealed: null,
    accessExpiresAt: null,
    syncCursor: null,
    status: 'active',
    lastSyncAt: null,
    lastError: null,
    guestsResync: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  }
  t.store.connections.set(id, row)
  t.host.grants.set(t.host.key(row.memberId, row.provider), {
    grant: { id, moduleId: 'calendar', ownerId: row.memberId, provider: row.provider, scopes: LEGACY_GRANTED_SCOPES[row.provider], accountEmail: row.accountEmail, createdAt: NOW, updatedAt: NOW },
    access: tokens.access ?? 'access-1',
    refuse: tokens.refuse ?? null,
  })
  return row
}

const grantOf = (over: Partial<OAuthGrant> = {}): OAuthGrant => ({
  id: 'grant-1',
  moduleId: 'calendar',
  ownerId: 'ana',
  provider: 'google',
  scopes: LEGACY_GRANTED_SCOPES.google,
  accountEmail: 'ana@gmail.com',
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
})

function localEvent(over: Partial<EventRow> & Record<string, unknown> = {}): EventRow {
  return {
    id: 'ev-1',
    ownerId: 'ana',
    title: 'Dentist',
    notes: null,
    startsAt: new Date('2026-12-05T09:00:00Z'),
    endsAt: new Date('2026-12-05T10:00:00Z'),
    timeZone: 'Europe/Berlin',
    allDay: false,
    location: null,
    callId: null,
    visibility: 'busy',
    status: 'confirmed',
    source: 'local',
    externalId: null,
    etag: null,
    rrule: null,
    exdates: [],
    recurrenceEndsAt: null,
    recurrenceId: null,
    originalStart: null,
    createdBy: 'ana',
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  }
}

const GOOGLE_LIST = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
const isList = (c: Call) => c.method === 'GET' && c.url.origin + c.url.pathname === GOOGLE_LIST
const emptyGoogleList: Handler = (c) => (isList(c) ? json(200, { items: [], nextSyncToken: 'sync-0' }) : null)


describe('what calendar asks of the host OAuth service', () => {
  it('Google and Microsoft with the calendar scopes, on the callback URLs registered at the providers, and the connected hook', async () => {
    const seen: OAuthGrant[] = []
    const d = calendarOAuthDeclaration(async (g) => void seen.push(g))
    expect(d.providers).toEqual({
      google: { scopes: ['https://www.googleapis.com/auth/calendar.events'], callbackPath: '/api/calendar/oauth/google/callback' },
      microsoft: { scopes: ['Calendars.ReadWrite'], callbackPath: '/api/calendar/oauth/microsoft/callback' },
    })
    expect(CALENDAR_SCOPES.google).toEqual(['https://www.googleapis.com/auth/calendar.events'])
    expect(CALLBACK_PATH.microsoft).toBe('/api/calendar/oauth/microsoft/callback')
    await d.onConnected!(grantOf())
    expect(seen).toEqual([grantOf()])
  })
})

describe('not configured', () => {
  it('connect fails loud pointing to Settings → Sign-in apps (the host refusal in calendar terms), and the status lists the missing settings', async () => {
    const { deps } = setup({ configured: [] })
    const err = await connectStart(deps, 'ana', 'google').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(CalendarError)
    expect((err as CalendarError).code).toBe('not_configured')
    expect((err as Error).message).toBe('Google sign-in is not set up yet: an admin adds it in Settings → Sign-in apps.')
    await expect(connectStart(deps, 'ana', 'microsoft')).rejects.toThrow(/Microsoft sign-in is not set up yet/)
    expect(await providerStatus(deps)).toEqual([
      { provider: 'google', label: 'Google Calendar', configured: false, missing: ['GOOGLE_OAUTH_CLIENT_SECRET'] },
      expect.objectContaining({ provider: 'microsoft', label: 'Microsoft 365 / Outlook', configured: false }),
    ])
  })

  it('refuses an unknown provider before asking the host', async () => {
    const { deps, host } = setup()
    await expect(connectStart(deps, 'ana', 'apple')).rejects.toThrow(/provider must be one of google, microsoft/)
    expect(host.starts).toEqual([])
  })
})

describe('connect (the host runs the sign-in)', () => {
  it('start: the host sign-in for the member and provider, back to the calendar page; its URL and expiry passed on', async () => {
    const { deps, host } = setup()
    const out = await connectStart(deps, 'ana', 'google')
    expect(out).toEqual({ provider: 'google', authorizationUrl: 'https://idp.example/google/authorize?n=1', expiresAt: '2026-12-04T12:10:00.000Z' })
    await connectStart(deps, 'ana', 'microsoft')
    expect(host.starts).toEqual([
      { ownerId: 'ana', provider: 'google', returnTo: '/m/calendar?connected=google' },
      { ownerId: 'ana', provider: 'microsoft', returnTo: '/m/calendar?connected=microsoft' },
    ])
  })

  it('a stored grant becomes the member’s connection (the tokens stay the host’s); a reconnect keeps the id and starts the read over', async () => {
    const { deps, store, audits } = setup()
    const out = await connectionFromGrant(deps, grantOf())
    expect(out).toMatchObject({ id: 'grant-1', provider: 'google', accountEmail: 'ana@gmail.com', status: 'active' })
    expect(await listConnections(deps, 'ana')).toEqual([expect.objectContaining({ provider: 'google', accountEmail: 'ana@gmail.com', status: 'active' })])
    const row = store.connections.get('grant-1')!
    expect(row).toMatchObject({ refreshTokenSealed: null, accessTokenSealed: null, memberId: 'ana' })
    expect(audits).toEqual(['calendar.sync_connected'])
    await store.updateConnection('grant-1', { syncCursor: JSON.stringify({ kind: 'sync', value: 'S1' }), updatedAt: NOW })
    await connectionFromGrant(deps, grantOf({ id: 'grant-2', accountEmail: 'ana2@gmail.com' }))
    expect([...store.connections.keys()]).toEqual(['grant-1'])
    expect(store.connections.get('grant-1')).toMatchObject({ accountEmail: 'ana2@gmail.com', syncCursor: null })
    expect(await listConnections(deps, 'ben')).toEqual([])
  })

  it('disconnect removes the connection and the host grant, keeps the events as local copies', async () => {
    const t = setup()
    const { deps, store, audits, host } = t
    connection(t)
    store.events.set('ev-1', { ...localEvent(), syncConnectionId: 'conn-1', syncExternalId: 'g1' })
    await disconnect(deps, 'ana', 'google')
    expect(await listConnections(deps, 'ana')).toEqual([])
    expect(host.disconnects).toEqual(['ana:google'])
    expect(host.grants.size).toBe(0)
    expect(store.events.get('ev-1')).toMatchObject({ title: 'Dentist', syncConnectionId: null })
    expect(audits).toEqual(['calendar.sync_disconnected'])
    await expect(disconnect(deps, 'ben', 'google')).rejects.toThrow(/No Google Calendar is connected/)
  })
})

describe('connections from before the host OAuth service (no reconnect)', () => {
  it('their tokens move into host grants once, same id and scopes, and sync keeps working with them', async () => {
    const t = setup({ handlers: [emptyGoogleList] })
    const legacy = tokenSeal(tokenSealKey('master-key-for-tests'))
    const row: ConnectionRow = {
      id: 'old-1',
      memberId: 'ana',
      provider: 'google',
      accountEmail: 'ana@gmail.com',
      refreshTokenSealed: legacy.seal('legacy-refresh', 'old-1', 'refresh'),
      accessTokenSealed: legacy.seal('legacy-access', 'old-1', 'access'),
      accessExpiresAt: new Date(NOW.getTime() + 3600_000),
      syncCursor: JSON.stringify({ kind: 'sync', value: 'S9' }),
      status: 'active',
      lastSyncAt: null,
      lastError: null,
      guestsResync: null,
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: NOW,
    }
    t.store.connections.set(row.id, row)
    expect(await importLegacyTokens(t.deps, legacy)).toBe(1)
    expect(t.host.imports).toEqual([
      {
        id: 'old-1',
        ownerId: 'ana',
        provider: 'google',
        scopes: LEGACY_GRANTED_SCOPES.google,
        accountEmail: 'ana@gmail.com',
        refreshToken: 'legacy-refresh',
        accessToken: 'legacy-access',
        accessExpiresAt: new Date(NOW.getTime() + 3600_000),
        createdAt: new Date('2026-12-01T00:00:00Z'),
      },
    ])
    expect(t.host.grants.get('ana:google')!.grant).toMatchObject({ id: 'old-1', moduleId: 'calendar', ownerId: 'ana', provider: 'google', scopes: LEGACY_GRANTED_SCOPES.google, accountEmail: 'ana@gmail.com' })
    expect(await importLegacyTokens(t.deps, legacy)).toBe(0)
    expect(t.host.imports).toHaveLength(1)
    await syncConnection(t.deps, t.store.connections.get('old-1')!)
    expect(t.calls.find(isList)!.headers.authorization).toBe('Bearer legacy-access')
    expect(t.calls.find(isList)!.url.searchParams.get('syncToken')).toBe('S9')
  })

  it('a token that does not open fails loud instead of being skipped', async () => {
    const t = setup()
    connection(t, { id: 'old-2', refreshTokenSealed: 'garbage' })
    t.host.grants.clear()
    await expect(importLegacyTokens(t.deps, tokenSeal(tokenSealKey('master-key-for-tests')))).rejects.toThrow()
    expect(t.host.imports).toEqual([])
  })
})

describe('access tokens (refreshed by the host)', () => {
  it('every provider call carries the host’s current access token for the member', async () => {
    const t = setup({ handlers: [emptyGoogleList] })
    connection(t, {}, { access: 'access-2' })
    await syncConnection(t.deps, t.store.connections.get('conn-1')!)
    expect(t.calls.filter(isList).map((c) => c.headers.authorization)).toEqual(['Bearer access-2'])
  })

  it('a refused refresh marks the connection as failing with the provider error', async () => {
    const t = setup()
    const { deps, store } = t
    connection(t, {}, { refuse: 'Google refused the refresh: invalid_grant' })
    await expect(syncConnection(deps, store.connections.get('conn-1')!)).rejects.toThrow(/invalid_grant/)
    expect(store.connections.get('conn-1')).toMatchObject({ status: 'error', lastError: expect.stringContaining('invalid_grant') })
    expect(t.calls).toEqual([])
  })
})

describe('incremental pull', () => {
  it('Google: first read pages from a window, then keeps the syncToken; cancelled deletes', async () => {
    const pages: Record<string, unknown> = {
      first: {
        items: [
          { id: 'g1', etag: '"e1"', updated: '2026-12-01T10:00:00Z', summary: 'Standup', start: { dateTime: '2026-12-05T09:00:00+01:00', timeZone: 'Europe/Berlin' }, end: { dateTime: '2026-12-05T09:15:00+01:00' } },
        ],
        nextPageToken: 'p2',
      },
      p2: { items: [{ id: 'g2', etag: '"e2"', summary: 'Holiday', start: { date: '2026-12-24' }, end: { date: '2026-12-27' }, visibility: 'private' }], nextSyncToken: 'S1' },
      S1: { items: [{ id: 'g1', status: 'cancelled' }], nextSyncToken: 'S2' },
    }
    const { deps, store, host, calls } = setup({
      handlers: [
        (c) => {
          if (!isList(c)) return null
          const key = c.url.searchParams.get('syncToken') ?? c.url.searchParams.get('pageToken') ?? 'first'
          return json(200, pages[key])
        },
      ],
    })
    connection({ store, host })
    const first = await syncConnection(deps, store.connections.get('conn-1')!)
    expect(first).toEqual({ pushed: 0, pulled: 2, done: true })
    expect(calls[0]!.url.searchParams.get('timeMin')).toBe('2026-11-04T12:00:00.000Z')
    expect(calls[0]!.url.searchParams.get('singleEvents')).toBe('true')
    const events = [...store.events.values()]
    expect(events.find((e) => e.syncExternalId === 'g1')).toMatchObject({
      ownerId: 'ana',
      title: 'Standup',
      source: 'google',
      externalId: 'g1',
      startsAt: new Date('2026-12-05T08:00:00Z'),
      endsAt: new Date('2026-12-05T08:15:00Z'),
      allDay: false,
      syncEtag: '"e1"',
    })
    expect(events.find((e) => e.syncExternalId === 'g2')).toMatchObject({
      allDay: true,
      visibility: 'private',
      timeZone: 'Europe/Berlin',
      startsAt: new Date('2026-12-23T23:00:00Z'),
      endsAt: new Date('2026-12-26T23:00:00Z'),
    })
    expect(JSON.parse(store.connections.get('conn-1')!.syncCursor!)).toEqual({ kind: 'sync', value: 'S1' })
    await syncConnection(deps, store.connections.get('conn-1')!)
    expect(calls.at(-1)!.url.searchParams.get('syncToken')).toBe('S1')
    expect(calls.at(-1)!.url.searchParams.get('timeMin')).toBeNull()
    expect([...store.events.values()].map((e) => e.syncExternalId)).toEqual(['g2'])
  })

  it('Google: an expired syncToken (410) starts a full read over', async () => {
    const { deps, store, host, calls } = setup({
      handlers: [(c) => (isList(c) && c.url.searchParams.get('syncToken') === 'OLD' ? new Response('', { status: 410 }) : null), emptyGoogleList],
    })
    connection({ store, host }, { syncCursor: JSON.stringify({ kind: 'sync', value: 'OLD' }) })
    await syncConnection(deps, store.connections.get('conn-1')!)
    expect(calls.filter(isList).map((c) => c.url.searchParams.has('timeMin'))).toEqual([false, true])
    expect(JSON.parse(store.connections.get('conn-1')!.syncCursor!)).toEqual({ kind: 'sync', value: 'sync-0' })
  })

  it('Microsoft: follows nextLink, keeps the deltaLink, @removed deletes', async () => {
    const base = 'https://graph.microsoft.com/v1.0/me/calendarView/delta'
    const { deps, store, host, calls } = setup({
      handlers: [
        (c) => {
          if (c.url.origin + c.url.pathname !== base) return null
          if (c.url.searchParams.get('$deltatoken') === 'D1') return json(200, { value: [{ id: 'm1', '@removed': { reason: 'deleted' } }], '@odata.deltaLink': `${base}?$deltatoken=D2` })
          if (c.url.searchParams.get('$skiptoken') === 'K') {
            return json(200, {
              value: [{ id: 'm2', subject: 'Offsite', isAllDay: true, start: { dateTime: '2026-12-10T00:00:00.0000000' }, end: { dateTime: '2026-12-11T00:00:00.0000000' } }],
              '@odata.deltaLink': `${base}?$deltatoken=D1`,
            })
          }
          return json(200, {
            value: [
              {
                id: 'm1',
                '@odata.etag': 'W/"x"',
                lastModifiedDateTime: '2026-12-02T08:00:00Z',
                subject: 'Review',
                bodyPreview: 'Agenda',
                location: { displayName: 'Room 2' },
                start: { dateTime: '2026-12-08T14:00:00.0000000', timeZone: 'UTC' },
                end: { dateTime: '2026-12-08T15:00:00.0000000', timeZone: 'UTC' },
                sensitivity: 'normal',
                showAs: 'tentative',
              },
            ],
            '@odata.nextLink': `${base}?$skiptoken=K`,
          })
        },
      ],
    })
    connection({ store, host }, { provider: 'microsoft' })
    await syncConnection(deps, store.connections.get('conn-1')!)
    expect(calls[0]!.headers.prefer).toContain('outlook.timezone="UTC"')
    expect(calls[0]!.url.searchParams.get('startDateTime')).toBe('2026-11-04T12:00:00.000Z')
    const m1 = [...store.events.values()].find((e) => e.syncExternalId === 'm1')!
    expect(m1).toMatchObject({ title: 'Review', notes: 'Agenda', location: 'Room 2', status: 'tentative', source: 'microsoft', startsAt: new Date('2026-12-08T14:00:00Z') })
    expect([...store.events.values()].find((e) => e.syncExternalId === 'm2')).toMatchObject({ allDay: true, startsAt: new Date('2026-12-09T23:00:00Z') })
    expect(JSON.parse(store.connections.get('conn-1')!.syncCursor!).value).toContain('$deltatoken=D1')
    await syncConnection(deps, store.connections.get('conn-1')!)
    expect([...store.events.values()].map((e) => e.syncExternalId)).toEqual(['m2'])
  })

  it('maps cancelled / removed events to deletions and skips shapes without times', () => {
    const ctx = { zone: 'UTC', now: NOW, account: 'ana@gmail.com' }
    expect(mapGoogleEvent({ id: 'x', status: 'cancelled' }, ctx)?.deleted).toBe(true)
    expect(mapGoogleEvent({ id: 'x' }, ctx)).toBeNull()
    expect(mapGraphEvent({ id: 'y', isCancelled: true }, ctx)?.deleted).toBe(true)
  })
})

describe('who a meeting is with (the interaction ledger)', () => {
  const ctx = { zone: 'Europe/Berlin', now: NOW, account: 'ana@gmail.com' }

  // Calendar API v3, Events resource (singleEvents=true): one instance of a series someone else organises.
  const googleInstance = {
    etag: '"3181161784712000"',
    id: '4eahs9ghkhrvkld72hogu9ph3e_20261210T150000Z',
    status: 'confirmed',
    updated: '2026-12-01T10:00:00.000Z',
    summary: 'Quarterly review',
    description: 'Numbers first',
    iCalUID: '4eahs9ghkhrvkld72hogu9ph3e@google.com',
    recurringEventId: '4eahs9ghkhrvkld72hogu9ph3e',
    originalStartTime: { dateTime: '2026-12-10T16:00:00+01:00', timeZone: 'Europe/Berlin' },
    start: { dateTime: '2026-12-10T16:00:00+01:00', timeZone: 'Europe/Berlin' },
    end: { dateTime: '2026-12-10T17:00:00+01:00', timeZone: 'Europe/Berlin' },
    organizer: { email: 'mara@northwind.example', displayName: 'Mara Voss' },
    attendees: [
      { email: 'mara@northwind.example', displayName: 'Mara Voss', organizer: true, responseStatus: 'accepted' },
      { email: 'ana@gmail.com', self: true, responseStatus: 'tentative' },
      { email: 'Li.Chen@Northwind.example', displayName: 'Li Chen', optional: true, responseStatus: 'needsAction' },
      { email: 'tom@northwind.example', responseStatus: 'declined' },
      { email: 'c_1888abc@resource.calendar.google.com', displayName: 'Room Berlin 3', resource: true, responseStatus: 'accepted' },
    ],
  }

  it('Google: the organiser, the guests without rooms and without the owner’s own (self) entry, the owner’s answer, the instance’s UID', () => {
    expect(mapGoogleEvent(googleInstance, ctx)).toMatchObject({
      organizer: 'mara@northwind.example',
      icalUid: '4eahs9ghkhrvkld72hogu9ph3e@google.com#2026-12-10T15:00:00.000Z',
      ownerRsvp: 'tentative',
      guests: [
        { email: 'li.chen@northwind.example', name: 'Li Chen', role: 'optional', rsvp: 'needs_action' },
        { email: 'tom@northwind.example', name: null, role: 'required', rsvp: 'declined' },
      ],
    })
  })

  it('Google: a meeting the owner organises (organizer.self) has no other organiser and no answer of theirs; a single event’s UID is plain', () => {
    const own = mapGoogleEvent(
      {
        id: 'g7',
        etag: '"7"',
        iCalUID: 'g7@google.com',
        summary: 'Pricing',
        start: { dateTime: '2026-12-08T10:00:00Z' },
        end: { dateTime: '2026-12-08T11:00:00Z' },
        organizer: { email: 'ana@gmail.com', self: true },
        attendees: [
          { email: 'ana@gmail.com', self: true, organizer: true, responseStatus: 'accepted' },
          { email: 'mara@northwind.example', responseStatus: 'accepted' },
        ],
      },
      ctx,
    )
    expect(own).toMatchObject({ organizer: null, icalUid: 'g7@google.com', ownerRsvp: null, guests: [{ email: 'mara@northwind.example', rsvp: 'accepted' }] })
    expect(mapGoogleEvent({ id: 'g8', start: { dateTime: '2026-12-08T10:00:00Z' }, end: { dateTime: '2026-12-08T11:00:00Z' } }, ctx)).toMatchObject({ organizer: null, guests: [] })
  })

  it('Google: an answer outside the documented set fails loud', () => {
    expect(() => mapGoogleEvent({ ...googleInstance, attendees: [{ email: 'x@y.example', responseStatus: 'maybe' }] }, ctx)).toThrow(CalendarError)
  })

  // Microsoft Graph v1.0, event resource (calendarView/delta returns the properties GET calendarView does).
  const graphEvent = {
    id: 'AAMkAGI1AAAt9AHjAAA=',
    '@odata.etag': 'W/"ZlnW4RIAV06KYYwlrfNZvQAAKGWwbw=="',
    lastModifiedDateTime: '2026-12-02T08:00:00Z',
    iCalUId: '040000008200E00074C5B7101A82E00800000000D3F4C5E7B5C2DB01000000000000000010000000',
    subject: 'Contract review',
    isOrganizer: false,
    responseStatus: { response: 'accepted', time: '2026-12-02T08:00:00Z' },
    start: { dateTime: '2026-12-09T10:00:00.0000000', timeZone: 'UTC' },
    end: { dateTime: '2026-12-09T11:00:00.0000000', timeZone: 'UTC' },
    organizer: { emailAddress: { name: 'Mara Voss', address: 'Mara@Northwind.example' } },
    attendees: [
      { type: 'required', status: { response: 'none', time: '0001-01-01T00:00:00Z' }, emailAddress: { name: 'Ana Lind', address: 'Ana@Contoso.example' } },
      { type: 'optional', status: { response: 'tentativelyAccepted', time: '2026-12-02T09:00:00Z' }, emailAddress: { name: 'Li Chen', address: 'li@northwind.example' } },
      { type: 'required', status: { response: 'declined', time: '2026-12-02T09:30:00Z' }, emailAddress: { name: 'Tom Berg', address: 'tom@northwind.example' } },
      { type: 'resource', status: { response: 'accepted', time: '2026-12-02T08:00:00Z' }, emailAddress: { name: 'Conf Room 1', address: 'room1@contoso.example' } },
    ],
  }
  const contoso = { ...ctx, account: 'ana@contoso.example' }

  it('Microsoft: the organiser, the guests without resources and without the connected account’s own entry, the owner’s answer, the iCalUId', () => {
    expect(mapGraphEvent(graphEvent, contoso)).toMatchObject({
      organizer: 'mara@northwind.example',
      icalUid: '040000008200E00074C5B7101A82E00800000000D3F4C5E7B5C2DB01000000000000000010000000',
      ownerRsvp: 'accepted',
      guests: [
        { email: 'li@northwind.example', name: 'Li Chen', role: 'optional', rsvp: 'tentative' },
        { email: 'tom@northwind.example', name: 'Tom Berg', role: 'required', rsvp: 'declined' },
      ],
    })
  })

  it('Microsoft: a meeting the owner organises (isOrganizer) has no other organiser; without the account’s address its guests fail loud', () => {
    const own = mapGraphEvent({ ...graphEvent, isOrganizer: true, organizer: { emailAddress: { address: 'ana@contoso.example' } }, responseStatus: { response: 'organizer' } }, contoso)
    expect(own).toMatchObject({ organizer: null, ownerRsvp: null })
    expect(() => mapGraphEvent(graphEvent, { ...ctx, account: null })).toThrow(/address is unknown/)
  })

  it('a pulled meeting is stored with its guests (origin sync) and who organised it; nothing but the provider is called (no mail)', async () => {
    const { deps, store, host, calls } = setup({ handlers: [(c) => (isList(c) ? json(200, { items: [googleInstance], nextSyncToken: 'S1' }) : null)] })
    connection({ store, host })
    await syncConnection(deps, store.connections.get('conn-1')!)
    const e = [...store.events.values()][0]!
    expect(e).toMatchObject({ source: 'google', syncOrganizer: 'mara@northwind.example', syncIcalUid: '4eahs9ghkhrvkld72hogu9ph3e@google.com#2026-12-10T15:00:00.000Z', syncOwnerRsvp: 'tentative' })
    expect(store.guests.map((g) => [g.eventId, g.email, g.role, g.rsvp, g.origin])).toEqual([
      [e.id, 'li.chen@northwind.example', 'optional', 'needs_action', 'sync'],
      [e.id, 'tom@northwind.example', 'required', 'declined', 'sync'],
    ])
    expect(calls.map((c) => `${c.method} ${c.url.origin}`)).toEqual(['GET https://www.googleapis.com'])
  })

  it('a connection synced before guests were read reads everything once more, applying copies whose etag it holds; then incremental again', async () => {
    let incremental = 0
    const { deps, store, host, calls } = setup({
      handlers: [
        (c) => {
          if (!isList(c)) return null
          if (c.url.searchParams.get('syncToken') === 'S10') {
            incremental++
            return json(200, { items: [{ ...googleInstance, attendees: [] }], nextSyncToken: 'S11' })
          }
          // The full read: the same copy (etag held) now read with its guests.
          return json(200, { items: [googleInstance], nextSyncToken: 'S10' })
        },
      ],
    })
    connection({ store, host }, { syncCursor: JSON.stringify({ kind: 'sync', value: 'S9' }), guestsResync: 'pending' })
    store.events.set('ev-9', {
      ...localEvent({ id: 'ev-9', source: 'google', externalId: googleInstance.id, createdBy: 'calendar-sync:google' }),
      syncConnectionId: 'conn-1',
      syncExternalId: googleInstance.id,
      syncEtag: googleInstance.etag,
    })
    await syncConnection(deps, store.connections.get('conn-1')!)
    expect(calls[0]!.url.searchParams.get('syncToken')).toBeNull()
    expect(calls[0]!.url.searchParams.get('timeMin')).not.toBeNull()
    expect(store.events.get('ev-9')).toMatchObject({ syncOrganizer: 'mara@northwind.example', syncOwnerRsvp: 'tentative' })
    expect(store.guests.filter((g) => g.eventId === 'ev-9').map((g) => g.email)).toEqual(['li.chen@northwind.example', 'tom@northwind.example'])
    expect(store.connections.get('conn-1')).toMatchObject({ guestsResync: null, syncCursor: JSON.stringify({ kind: 'sync', value: 'S10' }) })

    // Done: an incremental read again, and a copy whose etag is held is our echo once more (not applied).
    await syncConnection(deps, store.connections.get('conn-1')!)
    expect(incremental).toBe(1)
    expect(store.guests.filter((g) => g.eventId === 'ev-9')).toHaveLength(2)
  })

  it('a reconnect before the resync finished starts it over', async () => {
    const t = setup()
    connection(t, { id: 'grant-1', guestsResync: 'reading', syncCursor: JSON.stringify({ kind: 'page', value: 'p3' }) })
    await connectionFromGrant(t.deps, grantOf())
    expect(t.store.connections.get('grant-1')).toMatchObject({ guestsResync: 'pending', syncCursor: null })
  })
})

describe('local → remote push', () => {
  it('a new local event goes through the outbox to the first connection and keeps the provider id', async () => {
    let created: Record<string, unknown> = {}
    const { deps, store, host, calls } = setup({
      handlers: [
        (c) => {
          if (!(c.method === 'POST' && c.url.href === GOOGLE_LIST)) return null
          created = JSON.parse(c.body) as Record<string, unknown>
          return json(200, { id: 'g-new', etag: '"n1"', updated: '2026-12-04T12:00:01Z' })
        },
        (c) => (isList(c) ? json(200, { items: [{ id: 'g-new', etag: '"n1"', summary: 'Dentist', start: { dateTime: '2026-12-05T09:00:00Z' }, end: { dateTime: '2026-12-05T10:00:00Z' } }], nextSyncToken: 'S' }) : null),
      ],
    })
    connection({ store, host })
    const ev = localEvent()
    store.events.set(ev.id, ev)
    const hook = outboxHook(store, () => 'o1', () => NOW)
    await hook.changed(ev)
    await hook.changed(localEvent({ id: 'series', rrule: 'FREQ=WEEKLY' }))
    expect(store.queue.map((o) => o.eventId)).toEqual(['ev-1'])
    const pass = await syncConnection(deps, store.connections.get('conn-1')!)
    expect(pass.pushed).toBe(1)
    expect(created).toMatchObject({ summary: 'Dentist', start: { dateTime: '2026-12-05T09:00:00.000Z', timeZone: 'Europe/Berlin' } })
    expect(store.events.get('ev-1')).toMatchObject({ syncConnectionId: 'conn-1', syncExternalId: 'g-new', syncEtag: '"n1"', title: 'Dentist' })
    // The echo of our own write (same etag) is skipped: no duplicate.
    expect(store.events.size).toBe(1)
    expect(store.queue).toEqual([])
    expect(calls.some((c) => c.method === 'POST')).toBe(true)
  })

  it('a change is PATCHed with If-Match, a delete is DELETEd (Microsoft)', async () => {
    const { deps, store, host, calls } = setup({
      handlers: [
        (c) => (c.method === 'PATCH' ? json(200, { id: 'm1', '@odata.etag': 'W/"2"', lastModifiedDateTime: '2026-12-04T12:00:00Z' }) : null),
        (c) => (c.method === 'DELETE' ? new Response(null, { status: 204 }) : null),
        (c) => (c.url.pathname.endsWith('/calendarView/delta') ? json(200, { value: [], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=Z' }) : null),
      ],
    })
    connection({ store, host }, { provider: 'microsoft' })
    const ev = { ...localEvent(), syncConnectionId: 'conn-1', syncExternalId: 'm1', syncEtag: 'W/"1"' }
    store.events.set(ev.id, ev)
    const hook = outboxHook(store, (() => { let i = 0; return () => `o${++i}` })(), () => NOW)
    await hook.changed(ev)
    await hook.deleted({ ...ev, id: 'ev-2', syncExternalId: 'm9', syncEtag: 'W/"9"' })
    await syncConnection(deps, store.connections.get('conn-1')!)
    const patch = calls.find((c) => c.method === 'PATCH')!
    expect(patch.url.href).toBe('https://graph.microsoft.com/v1.0/me/events/m1')
    expect(patch.headers['if-match']).toBe('W/"1"')
    expect(JSON.parse(patch.body)).toMatchObject({ subject: 'Dentist', start: { dateTime: '2026-12-05T09:00:00.000', timeZone: 'UTC' }, showAs: 'busy' })
    expect(calls.find((c) => c.method === 'DELETE')!.url.href).toBe('https://graph.microsoft.com/v1.0/me/events/m9')
    expect(store.events.get('ev-1')!.syncEtag).toBe('W/"2"')
  })
})

describe('conflicts: the newer change wins, both are logged', () => {
  it('resolveConflict picks the newer side', () => {
    const a = new Date('2026-12-01T10:00:00Z')
    const b = new Date('2026-12-01T11:00:00Z')
    expect(resolveConflict(b, a)).toBe('local')
    expect(resolveConflict(a, b)).toBe('remote')
    expect(resolveConflict(a, null)).toBe('local')
    expect(resolveConflict(null, a)).toBe('remote')
  })

  const remoteEdit = (updated: string): Handler => (c) =>
    isList(c)
      ? json(200, { items: [{ id: 'g1', etag: '"r2"', updated, summary: 'Remote title', start: { dateTime: '2026-12-05T09:00:00Z' }, end: { dateTime: '2026-12-05T10:00:00Z' } }], nextSyncToken: 'S' })
      : null

  it('remote newer: the incoming copy overwrites the local change, the pending push is dropped', async () => {
    const { deps, store, host, conflicts, calls } = setup({
      handlers: [
        // The outbox goes first: the stale etag is refused (412), the provider's copy read back.
        (c) => (c.method === 'PATCH' ? new Response('', { status: 412 }) : null),
        (c) => (c.method === 'GET' && c.url.pathname.endsWith('/events/g1') ? json(200, { id: 'g1', etag: '"r2"', updated: '2026-12-04T11:00:00Z', summary: 'Remote title', start: { dateTime: '2026-12-05T09:00:00Z' }, end: { dateTime: '2026-12-05T10:00:00Z' } }) : null),
        remoteEdit('2026-12-04T11:00:00Z'),
      ],
    })
    connection({ store, host })
    store.events.set('ev-1', { ...localEvent({ title: 'Local title', updatedAt: new Date('2026-12-04T10:00:00Z') }), syncConnectionId: 'conn-1', syncExternalId: 'g1', syncEtag: '"r1"' })
    await outboxHook(store, () => 'o1', () => NOW).changed(store.events.get('ev-1')!)
    await syncConnection(deps, store.connections.get('conn-1')!)
    expect(store.events.get('ev-1')!.title).toBe('Remote title')
    expect(conflicts).toEqual([
      { connectionId: 'conn-1', eventId: 'ev-1', externalId: 'g1', kept: 'remote', localUpdatedAt: '2026-12-04T10:00:00.000Z', remoteUpdatedAt: '2026-12-04T11:00:00.000Z' },
    ])
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1)
  })

  it('local newer: an incoming older copy is not applied while the local change waits, and is logged', async () => {
    const { deps, store, host, conflicts } = setup({ handlers: [remoteEdit('2026-12-04T09:00:00Z')] })
    connection({ store, host })
    store.events.set('ev-1', { ...localEvent({ title: 'Local title', updatedAt: new Date('2026-12-04T10:00:00Z') }), syncConnectionId: 'conn-1', syncExternalId: 'g1', syncEtag: '"r1"' })
    // A pending push that this pass does not drain (outbox emptied first), so the pull meets it.
    store.queue.push({ id: 'o1', connectionId: 'conn-1', eventId: 'ev-1', op: 'upsert', externalId: null, etag: null, createdAt: NOW })
    const box = store.outbox
    store.outbox = async () => []
    await syncConnection(deps, store.connections.get('conn-1')!)
    store.outbox = box
    expect(store.events.get('ev-1')!.title).toBe('Local title')
    expect(conflicts).toEqual([expect.objectContaining({ eventId: 'ev-1', kept: 'local', remoteUpdatedAt: '2026-12-04T09:00:00.000Z' })])
    expect(store.queue).toHaveLength(1)
  })
})

describe('the background pass', () => {
  it('syncs due connections only (polls every few minutes) and survives a failing one', async () => {
    const t = setup({ handlers: [emptyGoogleList] })
    const { deps, store, setNow } = t
    connection(t, { id: 'c-ok' })
    connection(t, { id: 'c-bad', memberId: 'ben' }, { refuse: 'invalid_grant' })
    const r1 = await syncDue(deps)
    expect(r1).toEqual({ connections: 2, failed: 1 })
    expect(store.connections.get('c-bad')!.status).toBe('error')
    setNow(new Date(NOW.getTime() + 60_000))
    expect(await syncDue(deps)).toEqual({ connections: 0, failed: 0 })
    setNow(new Date(NOW.getTime() + 4 * 60_000))
    expect((await syncDue(deps)).connections).toBe(1)
  })

  it('the calendar service tells sync: create/change → changed(row), delete → deleted(row) before the row goes', async () => {
    const { createEvent, updateEvent, deleteEvent } = await import('../service')
    const { fixture, timed, user } = await import('../test-fixtures')
    const f = fixture()
    const seen: string[] = []
    f.deps.sync = {
      changed: async (row) => void seen.push(`changed:${row.title}`),
      deleted: async (row) => void seen.push(`deleted:${row.title}:${(await f.store.getEvent(row.id)) ? 'present' : 'gone'}`),
    }
    const ev = await createEvent(f.deps, user('ana'), timed('2026-11-16', '10:00', '11:00', { title: 'A' }))
    await updateEvent(f.deps, user('ana'), ev.id, { title: 'B' })
    await deleteEvent(f.deps, user('ana'), ev.id)
    expect(seen).toEqual(['changed:A', 'changed:B', 'deleted:B:present'])
  })

  it('tools: the person’s own connections and providers; an agent of no one is refused', async () => {
    const { createCalendarSyncTools } = await import('./tools')
    const t = setup({ configured: ['google'] })
    const { deps } = t
    connection(t)
    const tools = createCalendarSyncTools({
      deps: async () => deps,
      actorOf: async (ctx) => (ctx.principal.kind === 'human' ? { kind: 'user', userId: ctx.principal.id } : { kind: 'agent', id: ctx.principal.id }),
    })
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
    const human = { principal: { id: 'ana', kind: 'human' as const, roles: ['member' as const] }, requestId: 'r' }
    const out = (await byName['calendar.connections_list']!.handler(human, {})) as { connections: unknown[]; providers: Array<{ configured: boolean }> }
    expect(out.connections).toHaveLength(1)
    expect(out.providers.map((p) => p.configured)).toEqual([true, false])
    await expect(byName['calendar.connect_start']!.handler(human, { provider: 'microsoft' })).rejects.toThrow(/not set up yet/)
    const agent = { principal: { id: 'bot', kind: 'agent' as const, roles: ['agent' as const] }, requestId: 'r' }
    await expect(byName['calendar.connections_list']!.handler(agent, {})).rejects.toThrow(/Only a person/)
  })

  it('sync now reports per provider', async () => {
    const t = setup({ handlers: [emptyGoogleList] })
    const { deps } = t
    await expect(syncNow(deps, 'ana')).rejects.toThrow(/No Google or Microsoft calendar is connected/)
    connection(t)
    expect(await syncNow(deps, 'ana', 'google')).toEqual([{ provider: 'google', ok: true, pass: { pushed: 0, pulled: 0, done: true } }])
  })
})
