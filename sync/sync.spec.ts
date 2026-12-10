import type { EventRow } from '../store'
import { describe, expect, it } from 'vitest'
import { pkceChallenge } from '$lib/server/oauth/protocol'
import { grantSeal } from '$lib/server/oauth/seal'
import { createHostOAuth } from '$lib/server/oauth/service'
import { memoryOAuthStore } from '$lib/server/oauth/store'
import { CalendarError } from '../errors'
import { connectionFromGrant, connectStart, disconnect, importLegacyTokens, listConnections, providerStatus, syncNow, type ConnectionsDeps } from './connections'
import { outboxHook, resolveConflict, syncConnection, syncDue, type ConflictLog } from './engine'
import { calendarOAuthDeclaration, LEGACY_GRANTED_SCOPES, type SyncProvider } from './oauth'
import { mapGoogleEvent, mapGraphEvent } from './providers'
import { tokenSeal } from './seal'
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

const ENV = {
  GOOGLE_OAUTH_CLIENT_ID: 'gid',
  GOOGLE_OAUTH_CLIENT_SECRET: 'gsecret',
  MICROSOFT_OAUTH_CLIENT_ID: 'mid',
  MICROSOFT_OAUTH_CLIENT_SECRET: 'msecret',
  MICROSOFT_OAUTH_TENANT: 'common',
}
const NOW = new Date('2026-12-04T12:00:00Z')

/** Calendar sync over the real host OAuth service (memory store): the tokens are the host's (S5). */
function setup(opts: { env?: Record<string, string | undefined>; handlers?: Handler[]; now?: Date } = {}) {
  const store = memorySyncStore()
  const oauthStore = memoryOAuthStore()
  const hostSeal = grantSeal('master-key-for-tests')
  const { f, calls } = fakeFetch(opts.handlers ?? [])
  const conflicts: ConflictLog[] = []
  const audits: string[] = []
  let n = 0
  let clock = opts.now ?? NOW
  const host = createHostOAuth(async () => ({
    store: oauthStore,
    seal: hostSeal,
    fetch: f,
    env: opts.env ?? ENV,
    apps: { read: async () => null },
    origin: 'https://os.example.com',
    isActive: async () => true,
    now: () => clock,
    newId: () => `grant-${++n}`,
  }))
  const deps: ConnectionsDeps = {
    store,
    oauth: host.client('calendar', calendarOAuthDeclaration(async (g) => void (await connectionFromGrant(deps, g)))),
    fetch: f,
    zoneOf: async () => 'Europe/Berlin',
    conflict: async (e) => void conflicts.push(e),
    audit: async (e) => void audits.push(e.type),
    now: () => clock,
    newId: () => `id-${++n}`,
  }
  return { store, oauthStore, hostSeal, host, deps, calls, conflicts, audits, setNow: (d: Date) => (clock = d) }
}

type Setup = ReturnType<typeof setup>

/** A connected calendar: the calendar row plus the host grant holding its tokens. */
function connection(
  t: Pick<Setup, 'store' | 'oauthStore' | 'hostSeal'>,
  over: Partial<ConnectionRow> = {},
  tokens: { refresh?: string; access?: string | null; accessExpiresAt?: Date | null } = {},
): ConnectionRow {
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
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  }
  t.store.connections.set(id, row)
  const access = tokens.access === undefined ? 'access-1' : tokens.access
  t.oauthStore.grants.set(id, {
    id,
    moduleId: 'calendar',
    ownerId: row.memberId,
    provider: row.provider,
    scopes: LEGACY_GRANTED_SCOPES[row.provider],
    accountEmail: row.accountEmail,
    refreshTokenSealed: t.hostSeal.seal(tokens.refresh ?? 'refresh-1', id, 'refresh'),
    accessTokenSealed: access === null ? null : t.hostSeal.seal(access, id, 'access'),
    accessExpiresAt: tokens.accessExpiresAt === undefined ? new Date(NOW.getTime() + 3600_000) : tokens.accessExpiresAt,
    createdAt: NOW,
    updatedAt: NOW,
  })
  return row
}

/** The provider's answer on calendar's kept callback URL, through the host's generic flow. */
const complete = (t: Setup, input: { provider: SyncProvider; state: string; code: string; signedInAs: string | null }) =>
  t.host.completeCallback(input)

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

describe('not configured', () => {
  it('connect fails loud pointing to Settings → Sign-in apps, and the status lists the missing settings', async () => {
    const { deps } = setup({ env: { GOOGLE_OAUTH_CLIENT_ID: 'gid' } })
    const err = await connectStart(deps, 'ana', 'google').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(CalendarError)
    expect((err as CalendarError).code).toBe('not_configured')
    expect((err as Error).message).toBe('Google sign-in is not set up yet: an admin adds it in Settings → Sign-in apps.')
    await expect(connectStart(deps, 'ana', 'microsoft')).rejects.toThrow(/Microsoft sign-in is not set up yet/)
    expect(await providerStatus(deps)).toEqual([
      { provider: 'google', label: 'Google Calendar', configured: false, missing: ['GOOGLE_OAUTH_CLIENT_SECRET'] },
      expect.objectContaining({ provider: 'microsoft', configured: false }),
    ])
  })

  it('a box set up with the former calendar settings keeps connecting (no rename needed to keep working)', async () => {
    const { deps } = setup({ env: { GOOGLE_CALENDAR_CLIENT_ID: 'gid', GOOGLE_CALENDAR_CLIENT_SECRET: 'gs' } })
    const u = new URL((await connectStart(deps, 'ana', 'google')).authorizationUrl)
    expect(u.searchParams.get('client_id')).toBe('gid')
    expect((await providerStatus(deps))[0]).toMatchObject({ provider: 'google', configured: true })
  })

  it('refuses an unknown provider', async () => {
    const { deps } = setup()
    await expect(connectStart(deps, 'ana', 'apple')).rejects.toThrow(/provider must be one of google, microsoft/)
  })
})

describe('connect (authorization code + PKCE)', () => {
  it('start: an authorization URL with S256 challenge, offline access and the fixed callback', async () => {
    const { deps } = setup()
    const out = await connectStart(deps, 'ana', 'google')
    const u = new URL(out.authorizationUrl)
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(u.searchParams.get('client_id')).toBe('gid')
    expect(u.searchParams.get('redirect_uri')).toBe('https://os.example.com/api/calendar/oauth/google/callback')
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('access_type')).toBe('offline')
    expect(u.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/calendar.events')
    const ms = new URL((await connectStart(deps, 'ana', 'microsoft')).authorizationUrl)
    expect(ms.origin + ms.pathname).toBe('https://login.microsoftonline.com/common/oauth2/v2.0/authorize')
    expect(ms.searchParams.get('scope')).toBe('offline_access User.Read Calendars.ReadWrite')
  })

  it('callback: exchanges the code with the verifier, seals the tokens, takes the state once', async () => {
    let tokenBody = new URLSearchParams()
    const t = setup({
      handlers: [
        (c) => {
          if (c.url.href !== 'https://oauth2.googleapis.com/token') return null
          tokenBody = new URLSearchParams(c.body)
          return json(200, { access_token: 'acc-xyz', refresh_token: 'ref-xyz', expires_in: 3600, id_token: idToken({ email: 'ana@gmail.com' }) })
        },
      ],
    })
    const { deps, store, oauthStore, hostSeal, audits } = t
    const start = await connectStart(deps, 'ana', 'google')
    const u = new URL(start.authorizationUrl)
    const state = u.searchParams.get('state')!
    const out = await complete(t, { provider: 'google', state, code: 'the-code', signedInAs: 'ana' })
    expect(out.returnTo).toBe('/m/calendar?connected=google')
    expect(tokenBody.get('grant_type')).toBe('authorization_code')
    expect(tokenBody.get('code')).toBe('the-code')
    expect(tokenBody.get('redirect_uri')).toBe('https://os.example.com/api/calendar/oauth/google/callback')
    expect(pkceChallenge(tokenBody.get('code_verifier')!)).toBe(u.searchParams.get('code_challenge'))
    expect(await listConnections(deps, 'ana')).toEqual([expect.objectContaining({ provider: 'google', accountEmail: 'ana@gmail.com', status: 'active' })])
    const row = [...store.connections.values()][0]!
    expect(row.refreshTokenSealed).toBeNull()
    const grant = [...oauthStore.grants.values()][0]!
    expect(grant).toMatchObject({ moduleId: 'calendar', ownerId: 'ana', provider: 'google' })
    expect(grant.refreshTokenSealed).not.toContain('ref-xyz')
    expect(hostSeal.open(grant.refreshTokenSealed, grant.id, 'refresh')).toBe('ref-xyz')
    expect(audits).toEqual(['calendar.sync_connected'])
    await expect(complete(t, { provider: 'google', state, code: 'the-code', signedInAs: 'ana' })).rejects.toThrow(/expired or was used/)
  })

  it('callback: refuses a link another signed-in person opens, and a provider error', async () => {
    const t = setup({ handlers: [(c) => (c.url.pathname.endsWith('/token') ? json(400, { error: 'invalid_grant', error_description: 'Bad code' }) : null)] })
    const { deps } = t
    const s1 = new URL((await connectStart(deps, 'ana', 'google')).authorizationUrl).searchParams.get('state')!
    await expect(complete(t, { provider: 'google', state: s1, code: 'c', signedInAs: 'ben' })).rejects.toThrow(/started by someone else/)
    const s2 = new URL((await connectStart(deps, 'ana', 'google')).authorizationUrl).searchParams.get('state')!
    await expect(complete(t, { provider: 'google', state: s2, code: 'c', signedInAs: null })).rejects.toThrow(/invalid_grant: Bad code/)
  })

  it('Microsoft: the account address comes from /me', async () => {
    const t = setup({
      handlers: [
        (c) => (c.url.pathname.endsWith('/oauth2/v2.0/token') ? json(200, { access_token: 'a', refresh_token: 'r', expires_in: 3600 }) : null),
        (c) => (c.url.pathname === '/v1.0/me' ? json(200, { mail: null, userPrincipalName: 'ana@contoso.com' }) : null),
      ],
    })
    const u = new URL((await connectStart(t.deps, 'ana', 'microsoft')).authorizationUrl)
    expect(u.searchParams.get('redirect_uri')).toBe('https://os.example.com/api/calendar/oauth/microsoft/callback')
    await complete(t, { provider: 'microsoft', state: u.searchParams.get('state')!, code: 'c', signedInAs: 'ana' })
    expect((await listConnections(t.deps, 'ana'))[0]!.accountEmail).toBe('ana@contoso.com')
  })

  it('disconnect removes the connection, keeps the events as local copies', async () => {
    const t = setup()
    const { deps, store, audits } = t
    connection(t)
    store.events.set('ev-1', { ...localEvent(), syncConnectionId: 'conn-1', syncExternalId: 'g1' })
    await disconnect(deps, 'ana', 'google')
    expect(await listConnections(deps, 'ana')).toEqual([])
    expect(t.oauthStore.grants.size).toBe(0)
    expect(store.events.get('ev-1')).toMatchObject({ title: 'Dentist', syncConnectionId: null })
    expect(audits).toEqual(['calendar.sync_disconnected'])
    await expect(disconnect(deps, 'ben', 'google')).rejects.toThrow(/No Google Calendar is connected/)
  })
})

describe('connections from before the host OAuth service (no reconnect)', () => {
  it('their tokens move into host grants once, same id and scopes, and sync keeps working with them', async () => {
    const t = setup({ handlers: [emptyGoogleList] })
    const legacy = tokenSeal('master-key-for-tests')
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
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: NOW,
    }
    t.store.connections.set(row.id, row)
    expect(await importLegacyTokens(t.deps, legacy)).toBe(1)
    const grant = t.oauthStore.grants.get('old-1')!
    expect(grant).toMatchObject({ moduleId: 'calendar', ownerId: 'ana', provider: 'google', scopes: LEGACY_GRANTED_SCOPES.google, accountEmail: 'ana@gmail.com' })
    expect(t.hostSeal.open(grant.refreshTokenSealed, 'old-1', 'refresh')).toBe('legacy-refresh')
    expect(await importLegacyTokens(t.deps, legacy)).toBe(0)
    await syncConnection(t.deps, t.store.connections.get('old-1')!)
    expect(t.calls.find(isList)!.headers.authorization).toBe('Bearer legacy-access')
    expect(t.calls.find(isList)!.url.searchParams.get('syncToken')).toBe('S9')
  })

  it('a token that does not open fails loud instead of being skipped', async () => {
    const t = setup()
    connection(t, { id: 'old-2', refreshTokenSealed: 'garbage' })
    t.oauthStore.grants.clear()
    await expect(importLegacyTokens(t.deps, tokenSeal('master-key-for-tests'))).rejects.toThrow()
  })
})

describe('token refresh', () => {
  it('an expired access token is refreshed with the sealed refresh token and re-sealed (rotation kept)', async () => {
    let body = new URLSearchParams()
    const t = setup({
      handlers: [
        (c) => {
          if (!c.url.pathname.endsWith('/token')) return null
          body = new URLSearchParams(c.body)
          return json(200, { access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 })
        },
        emptyGoogleList,
      ],
    })
    const { deps, store, calls } = t
    connection(t, {}, { accessExpiresAt: new Date(NOW.getTime() - 1000) })
    await syncConnection(deps, store.connections.get('conn-1')!)
    expect(body.get('grant_type')).toBe('refresh_token')
    expect(body.get('refresh_token')).toBe('refresh-1')
    expect(body.get('scope')).toBe('openid email https://www.googleapis.com/auth/calendar.events')
    const list = calls.find(isList)!
    expect(list.headers.authorization).toBe('Bearer access-2')
    const grant = t.oauthStore.grants.get('conn-1')!
    expect(t.hostSeal.open(grant.accessTokenSealed!, 'conn-1', 'access')).toBe('access-2')
    expect(t.hostSeal.open(grant.refreshTokenSealed, 'conn-1', 'refresh')).toBe('refresh-2')
  })

  it('a refused refresh marks the connection as failing with the provider error', async () => {
    const t = setup({ handlers: [(c) => (c.url.pathname.endsWith('/token') ? json(400, { error: 'invalid_grant' }) : null)] })
    const { deps, store } = t
    connection(t, {}, { accessExpiresAt: null })
    await expect(syncConnection(deps, store.connections.get('conn-1')!)).rejects.toThrow(/invalid_grant/)
    expect(store.connections.get('conn-1')).toMatchObject({ status: 'error', lastError: expect.stringContaining('invalid_grant') })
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
    const { deps, store, oauthStore, hostSeal, calls } = setup({
      handlers: [
        (c) => {
          if (!isList(c)) return null
          const key = c.url.searchParams.get('syncToken') ?? c.url.searchParams.get('pageToken') ?? 'first'
          return json(200, pages[key])
        },
      ],
    })
    connection({ store, oauthStore, hostSeal })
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
    const { deps, store, oauthStore, hostSeal, calls } = setup({
      handlers: [(c) => (isList(c) && c.url.searchParams.get('syncToken') === 'OLD' ? new Response('', { status: 410 }) : null), emptyGoogleList],
    })
    connection({ store, oauthStore, hostSeal }, { syncCursor: JSON.stringify({ kind: 'sync', value: 'OLD' }) })
    await syncConnection(deps, store.connections.get('conn-1')!)
    expect(calls.filter(isList).map((c) => c.url.searchParams.has('timeMin'))).toEqual([false, true])
    expect(JSON.parse(store.connections.get('conn-1')!.syncCursor!)).toEqual({ kind: 'sync', value: 'sync-0' })
  })

  it('Microsoft: follows nextLink, keeps the deltaLink, @removed deletes', async () => {
    const base = 'https://graph.microsoft.com/v1.0/me/calendarView/delta'
    const { deps, store, oauthStore, hostSeal, calls } = setup({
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
    connection({ store, oauthStore, hostSeal }, { provider: 'microsoft' }, { refresh: 'r' })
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
    const ctx = { zone: 'UTC', now: NOW }
    expect(mapGoogleEvent({ id: 'x', status: 'cancelled' }, ctx)?.deleted).toBe(true)
    expect(mapGoogleEvent({ id: 'x' }, ctx)).toBeNull()
    expect(mapGraphEvent({ id: 'y', isCancelled: true }, ctx)?.deleted).toBe(true)
  })
})

describe('local → remote push', () => {
  it('a new local event goes through the outbox to the first connection and keeps the provider id', async () => {
    let created: Record<string, unknown> = {}
    const { deps, store, oauthStore, hostSeal, calls } = setup({
      handlers: [
        (c) => {
          if (!(c.method === 'POST' && c.url.href === GOOGLE_LIST)) return null
          created = JSON.parse(c.body) as Record<string, unknown>
          return json(200, { id: 'g-new', etag: '"n1"', updated: '2026-12-04T12:00:01Z' })
        },
        (c) => (isList(c) ? json(200, { items: [{ id: 'g-new', etag: '"n1"', summary: 'Dentist', start: { dateTime: '2026-12-05T09:00:00Z' }, end: { dateTime: '2026-12-05T10:00:00Z' } }], nextSyncToken: 'S' }) : null),
      ],
    })
    connection({ store, oauthStore, hostSeal })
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
    const { deps, store, oauthStore, hostSeal, calls } = setup({
      handlers: [
        (c) => (c.method === 'PATCH' ? json(200, { id: 'm1', '@odata.etag': 'W/"2"', lastModifiedDateTime: '2026-12-04T12:00:00Z' }) : null),
        (c) => (c.method === 'DELETE' ? new Response(null, { status: 204 }) : null),
        (c) => (c.url.pathname.endsWith('/calendarView/delta') ? json(200, { value: [], '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=Z' }) : null),
      ],
    })
    connection({ store, oauthStore, hostSeal }, { provider: 'microsoft' })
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
    const { deps, store, oauthStore, hostSeal, conflicts, calls } = setup({
      handlers: [
        // The outbox goes first: the stale etag is refused (412), the provider's copy read back.
        (c) => (c.method === 'PATCH' ? new Response('', { status: 412 }) : null),
        (c) => (c.method === 'GET' && c.url.pathname.endsWith('/events/g1') ? json(200, { id: 'g1', etag: '"r2"', updated: '2026-12-04T11:00:00Z', summary: 'Remote title', start: { dateTime: '2026-12-05T09:00:00Z' }, end: { dateTime: '2026-12-05T10:00:00Z' } }) : null),
        remoteEdit('2026-12-04T11:00:00Z'),
      ],
    })
    connection({ store, oauthStore, hostSeal })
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
    const { deps, store, oauthStore, hostSeal, conflicts } = setup({ handlers: [remoteEdit('2026-12-04T09:00:00Z')] })
    connection({ store, oauthStore, hostSeal })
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
    connection(t, { id: 'c-bad', memberId: 'ben' }, { accessExpiresAt: null })
    t.oauthStore.grants.set('c-bad', { ...t.oauthStore.grants.get('c-bad')!, refreshTokenSealed: 'garbage' })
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
    const t = setup({ env: { GOOGLE_OAUTH_CLIENT_ID: 'gid', GOOGLE_OAUTH_CLIENT_SECRET: 's' } })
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
