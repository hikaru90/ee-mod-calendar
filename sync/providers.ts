import type { Visibility } from '../types'
import { CalendarDate } from '@internationalized/date'
import { CalendarError } from '../errors'
import { addDays, dayStart, isTimeZone, localOf } from '../time'
import { PROVIDER_LABEL, type Fetch, type SyncProvider } from './oauth'

/**
 * The two calendar APIs behind one shape (plan/calendar.md §6): an incremental pull (Google
 * `syncToken`, Graph `calendarView/delta`) and a push of one event (create / change / delete).
 * Repeating events arrive as their single occurrences (Google `singleEvents`, Graph calendarView),
 * so every pulled event is a plain event here. Pure HTTP mapping: no store, no tokens kept.
 */

/** A provider event in our terms; `deleted` = cancelled / removed there. */
export type RemoteEvent = {
  externalId: string
  etag: string | null
  updatedAt: Date | null
  deleted: boolean
  title: string
  notes: string | null
  location: string | null
  startsAt: Date
  endsAt: Date
  allDay: boolean
  timeZone: string
  visibility: Visibility
  status: 'confirmed' | 'tentative'
}

/** A local event as it is sent out. */
export type OutgoingEvent = {
  title: string
  notes: string | null
  location: string | null
  startsAt: Date
  endsAt: Date
  allDay: boolean
  timeZone: string
  visibility: Visibility
  status: 'confirmed' | 'tentative' | 'cancelled'
}

/** Where the pull stands: the provider's token/link, or a page of the first full read. */
export type Cursor = { kind: 'sync'; value: string } | { kind: 'page'; value: string } | null

export type PullPage = { events: RemoteEvent[]; next: Cursor; done: boolean }

/** The cursor was refused (Google 410, Graph syncStateNotFound): start over with a full read. */
export class CursorExpired extends Error {}

/** The provider refused a push because the event changed there (412): the conflict rule decides. */
export class RemoteChanged extends Error {}

/** The event is gone there (404/410 on change). */
export class RemoteGone extends Error {}

export type PushResult = { externalId: string; etag: string | null; updatedAt: Date | null }

export type ProviderApi = {
  pull(token: string, cursor: Cursor, ctx: PullContext): Promise<PullPage>
  get(token: string, externalId: string, ctx: PullContext): Promise<RemoteEvent | null>
  create(token: string, ev: OutgoingEvent): Promise<PushResult>
  update(token: string, externalId: string, etag: string | null, ev: OutgoingEvent): Promise<PushResult>
  remove(token: string, externalId: string, etag: string | null): Promise<void>
}

/** What mapping needs: the member's zone (all-day events carry none) and now (the first read's window). */
export type PullContext = { zone: string; now: Date }

/** How far back the first full read reaches, and (Graph) how far ahead the view runs. */
export const PULL_WINDOW = { pastDays: 30, futureDays: 365 }

async function call(f: Fetch, provider: SyncProvider, url: string, init: RequestInit & { token: string }): Promise<Response> {
  const { token, headers, ...rest } = init
  const res = await f(url, { ...rest, headers: { accept: 'application/json', authorization: `Bearer ${token}`, ...(headers ?? {}) } })
  return res
}

async function fail(provider: SyncProvider, what: string, res: Response): Promise<never> {
  let detail: string
  try {
    const body = (await res.json()) as { error?: { message?: unknown; code?: unknown } | string }
    const e = body.error
    detail = typeof e === 'string' ? e : typeof e?.message === 'string' ? e.message.slice(0, 200) : ''
  } catch {
    detail = '' // no JSON body: the status alone
  }
  throw new CalendarError('upstream', `${PROVIDER_LABEL[provider]} ${what} failed (HTTP ${res.status}${detail ? `: ${detail}` : ''})`)
}

const date = (raw: unknown): Date | null => {
  if (typeof raw !== 'string') return null
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

const dayOf = (raw: string): CalendarDate => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw)
  if (!m) throw new Error(`not a day: ${JSON.stringify(raw)}`)
  return new CalendarDate(Number(m[1]), Number(m[2]), Number(m[3]))
}

const zoneOr = (raw: unknown, zone: string): string => (typeof raw === 'string' && isTimeZone(raw) ? raw : zone)

// ── Google Calendar API v3 ──────────────────────────────────────────────────────

const GOOGLE_EVENTS = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'

type GoogleTime = { dateTime?: string; date?: string; timeZone?: string }
type GoogleEvent = {
  id: string
  status?: string
  etag?: string
  updated?: string
  summary?: string
  description?: string
  location?: string
  start?: GoogleTime
  end?: GoogleTime
  visibility?: string
  transparency?: string
}

export function mapGoogleEvent(e: GoogleEvent, ctx: PullContext): RemoteEvent | null {
  const base = { externalId: e.id, etag: e.etag ?? null, updatedAt: date(e.updated) }
  if (e.status === 'cancelled') return { ...base, ...deletedShape(ctx) }
  if (!e.start || !e.end) return null
  const allDay = typeof e.start.date === 'string'
  const timeZone = zoneOr(e.start.timeZone, ctx.zone)
  let startsAt: Date | null
  let endsAt: Date | null
  if (allDay) {
    startsAt = dayStart(dayOf(e.start.date!), timeZone)
    endsAt = dayStart(dayOf(e.end.date ?? addDays(e.start.date!, 1)), timeZone)
  } else {
    startsAt = date(e.start.dateTime)
    endsAt = date(e.end.dateTime)
  }
  if (!startsAt || !endsAt || endsAt <= startsAt) return null
  return {
    ...base,
    deleted: false,
    title: e.summary?.trim() || '(no title)',
    notes: e.description ?? null,
    location: e.location ?? null,
    startsAt,
    endsAt,
    allDay,
    timeZone,
    visibility: e.visibility === 'private' || e.visibility === 'confidential' ? 'private' : 'busy',
    status: e.status === 'tentative' ? 'tentative' : 'confirmed',
  }
}

function deletedShape(ctx: PullContext) {
  return {
    deleted: true,
    title: '',
    notes: null,
    location: null,
    startsAt: ctx.now,
    endsAt: ctx.now,
    allDay: false,
    timeZone: ctx.zone,
    visibility: 'busy' as const,
    status: 'confirmed' as const,
  }
}

function googleBody(ev: OutgoingEvent): Record<string, unknown> {
  // Our all-day end is the midnight after the last day = Google's exclusive end date.
  const time = (at: Date): GoogleTime =>
    ev.allDay ? { date: localOf(at, ev.timeZone).day } : { dateTime: at.toISOString(), timeZone: ev.timeZone }
  return {
    summary: ev.title,
    description: ev.notes ?? '',
    location: ev.location ?? '',
    start: time(ev.startsAt),
    end: time(ev.endsAt),
    visibility: ev.visibility === 'private' ? 'private' : 'default',
    status: ev.status,
  }
}

const pushResult = (e: { id: string; etag?: string; updated?: string }): PushResult => ({ externalId: e.id, etag: e.etag ?? null, updatedAt: date(e.updated) })

export function googleApi(f: Fetch): ProviderApi {
  const p: SyncProvider = 'google'
  return {
    async pull(token, cursor, ctx) {
      const u = new URL(GOOGLE_EVENTS)
      u.searchParams.set('singleEvents', 'true')
      u.searchParams.set('showDeleted', 'true')
      u.searchParams.set('maxResults', '250')
      const sync = cursor?.kind === 'sync' ? splitGoogleSync(cursor.value) : null
      if (sync) {
        u.searchParams.set('syncToken', sync.syncToken)
        if (sync.pageToken) u.searchParams.set('pageToken', sync.pageToken)
      } else {
        u.searchParams.set('timeMin', new Date(ctx.now.getTime() - PULL_WINDOW.pastDays * 86_400_000).toISOString())
        if (cursor?.kind === 'page') u.searchParams.set('pageToken', cursor.value)
      }
      const res = await call(f, p, u.href, { token })
      if (res.status === 410) throw new CursorExpired('google sync token expired')
      if (!res.ok) await fail(p, 'event list', res)
      const body = (await res.json()) as { items?: GoogleEvent[]; nextPageToken?: string; nextSyncToken?: string }
      const events = (body.items ?? []).map((e) => mapGoogleEvent(e, ctx)).filter((e): e is RemoteEvent => e !== null)
      if (body.nextPageToken) {
        // An incremental read with more pages: Google wants the page token with the same syncToken.
        if (sync) return { events, next: { kind: 'sync', value: `${sync.syncToken}|page:${body.nextPageToken}` }, done: false }
        return { events, next: { kind: 'page', value: body.nextPageToken }, done: false }
      }
      if (!body.nextSyncToken) throw new CalendarError('upstream', 'Google Calendar list ended without a nextSyncToken')
      return { events, next: { kind: 'sync', value: body.nextSyncToken }, done: true }
    },
    async get(token, externalId, ctx) {
      const res = await call(f, p, `${GOOGLE_EVENTS}/${encodeURIComponent(externalId)}`, { token })
      if (res.status === 404 || res.status === 410) return null
      if (!res.ok) await fail(p, 'event read', res)
      return mapGoogleEvent((await res.json()) as GoogleEvent, ctx)
    },
    async create(token, ev) {
      const res = await call(f, p, GOOGLE_EVENTS, { token, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(googleBody(ev)) })
      if (!res.ok) await fail(p, 'event create', res)
      return pushResult((await res.json()) as GoogleEvent)
    },
    async update(token, externalId, etag, ev) {
      const res = await call(f, p, `${GOOGLE_EVENTS}/${encodeURIComponent(externalId)}`, {
        token,
        method: 'PATCH',
        headers: { 'content-type': 'application/json', ...(etag ? { 'if-match': etag } : {}) },
        body: JSON.stringify(googleBody(ev)),
      })
      if (res.status === 412) throw new RemoteChanged(externalId)
      if (res.status === 404 || res.status === 410) throw new RemoteGone(externalId)
      if (!res.ok) await fail(p, 'event change', res)
      return pushResult((await res.json()) as GoogleEvent)
    },
    async remove(token, externalId, etag) {
      const res = await call(f, p, `${GOOGLE_EVENTS}/${encodeURIComponent(externalId)}`, { token, method: 'DELETE', headers: etag ? { 'if-match': etag } : {} })
      if (res.status === 412) throw new RemoteChanged(externalId)
      if (res.status === 404 || res.status === 410) return
      if (!res.ok) await fail(p, 'event delete', res)
    },
  }
}

/** Google's incremental cursor may carry a page token: `syncToken|page:pageToken`. */
export function splitGoogleSync(value: string): { syncToken: string; pageToken: string | null } {
  const [syncToken, page] = value.split('|page:')
  return { syncToken: syncToken!, pageToken: page ?? null }
}

// ── Microsoft Graph ─────────────────────────────────────────────────────────────

const GRAPH = 'https://graph.microsoft.com/v1.0'

type GraphTime = { dateTime?: string; timeZone?: string }
type GraphEvent = {
  id: string
  '@removed'?: unknown
  '@odata.etag'?: string
  changeKey?: string
  lastModifiedDateTime?: string
  subject?: string
  bodyPreview?: string
  location?: { displayName?: string }
  start?: GraphTime
  end?: GraphTime
  isAllDay?: boolean
  isCancelled?: boolean
  sensitivity?: string
  showAs?: string
  originalStartTimeZone?: string
}

/** Graph date-times come without an offset; we ask for UTC (Prefer: outlook.timezone="UTC"). */
const graphUtc = (t: GraphTime | undefined): Date | null => {
  if (!t?.dateTime) return null
  const raw = /[zZ]|[+-]\d{2}:\d{2}$/.test(t.dateTime) ? t.dateTime : `${t.dateTime}Z`
  return date(raw)
}

export function mapGraphEvent(e: GraphEvent, ctx: PullContext): RemoteEvent | null {
  const base = { externalId: e.id, etag: e['@odata.etag'] ?? null, updatedAt: date(e.lastModifiedDateTime) }
  if (e['@removed'] !== undefined || e.isCancelled === true) return { ...base, ...deletedShape(ctx) }
  const allDay = e.isAllDay === true
  const timeZone = zoneOr(e.originalStartTimeZone, ctx.zone)
  let startsAt = graphUtc(e.start)
  let endsAt = graphUtc(e.end)
  if (!startsAt || !endsAt) return null
  if (allDay) {
    // An all-day event's start/end are midnights: keep the days, in the member's zone.
    startsAt = dayStart(dayOf(e.start!.dateTime!), timeZone)
    endsAt = dayStart(dayOf(e.end!.dateTime!), timeZone)
  }
  if (endsAt <= startsAt) return null
  return {
    ...base,
    deleted: false,
    title: e.subject?.trim() || '(no title)',
    notes: e.bodyPreview?.trim() ? e.bodyPreview : null,
    location: e.location?.displayName?.trim() ? e.location.displayName : null,
    startsAt,
    endsAt,
    allDay,
    timeZone,
    visibility: e.sensitivity === 'private' || e.sensitivity === 'confidential' ? 'private' : 'busy',
    status: e.showAs === 'tentative' ? 'tentative' : 'confirmed',
  }
}

function graphBody(ev: OutgoingEvent): Record<string, unknown> {
  const time = (at: Date): GraphTime =>
    ev.allDay
      ? { dateTime: `${localOf(at, ev.timeZone).day}T00:00:00`, timeZone: 'UTC' }
      : { dateTime: at.toISOString().replace('Z', ''), timeZone: 'UTC' }
  return {
    subject: ev.title,
    body: { contentType: 'text', content: ev.notes ?? '' },
    location: { displayName: ev.location ?? '' },
    start: time(ev.startsAt),
    end: time(ev.endsAt),
    isAllDay: ev.allDay,
    sensitivity: ev.visibility === 'private' ? 'private' : 'normal',
    showAs: ev.status === 'tentative' ? 'tentative' : 'busy',
  }
}

const graphResult = (e: GraphEvent): PushResult => ({ externalId: e.id, etag: e['@odata.etag'] ?? null, updatedAt: date(e.lastModifiedDateTime) })

export function graphApi(f: Fetch): ProviderApi {
  const p: SyncProvider = 'microsoft'
  const prefer = { prefer: 'outlook.timezone="UTC", odata.maxpagesize=100' }
  return {
    async pull(token, cursor, ctx) {
      let url: string
      if (cursor) url = cursor.value
      else {
        const u = new URL(`${GRAPH}/me/calendarView/delta`)
        u.searchParams.set('startDateTime', new Date(ctx.now.getTime() - PULL_WINDOW.pastDays * 86_400_000).toISOString())
        u.searchParams.set('endDateTime', new Date(ctx.now.getTime() + PULL_WINDOW.futureDays * 86_400_000).toISOString())
        url = u.href
      }
      if (!url.startsWith(`${GRAPH}/`)) throw new Error('calendar sync: a stored Graph cursor points outside graph.microsoft.com')
      const res = await call(f, p, url, { token, headers: prefer })
      if (res.status === 410) throw new CursorExpired('graph delta expired')
      if (!res.ok) {
        const clone = res.clone()
        try {
          const b = (await clone.json()) as { error?: { code?: string } }
          if (b.error?.code === 'syncStateNotFound' || b.error?.code === 'resyncRequired') throw new CursorExpired('graph delta expired')
        } catch (err) {
          if (err instanceof CursorExpired) throw err
        }
        await fail(p, 'event list', res)
      }
      const body = (await res.json()) as { value?: GraphEvent[]; '@odata.nextLink'?: string; '@odata.deltaLink'?: string }
      const events = (body.value ?? []).map((e) => mapGraphEvent(e, ctx)).filter((e): e is RemoteEvent => e !== null)
      if (body['@odata.nextLink']) return { events, next: { kind: 'page', value: body['@odata.nextLink'] }, done: false }
      if (!body['@odata.deltaLink']) throw new CalendarError('upstream', 'Microsoft Graph delta ended without a deltaLink')
      return { events, next: { kind: 'sync', value: body['@odata.deltaLink'] }, done: true }
    },
    async get(token, externalId, ctx) {
      const res = await call(f, p, `${GRAPH}/me/events/${encodeURIComponent(externalId)}`, { token, headers: prefer })
      if (res.status === 404) return null
      if (!res.ok) await fail(p, 'event read', res)
      return mapGraphEvent((await res.json()) as GraphEvent, ctx)
    },
    async create(token, ev) {
      const res = await call(f, p, `${GRAPH}/me/events`, { token, method: 'POST', headers: { 'content-type': 'application/json', ...prefer }, body: JSON.stringify(graphBody(ev)) })
      if (!res.ok) await fail(p, 'event create', res)
      return graphResult((await res.json()) as GraphEvent)
    },
    async update(token, externalId, etag, ev) {
      const res = await call(f, p, `${GRAPH}/me/events/${encodeURIComponent(externalId)}`, {
        token,
        method: 'PATCH',
        headers: { 'content-type': 'application/json', ...prefer, ...(etag ? { 'if-match': etag } : {}) },
        body: JSON.stringify(graphBody(ev)),
      })
      if (res.status === 412) throw new RemoteChanged(externalId)
      if (res.status === 404) throw new RemoteGone(externalId)
      if (!res.ok) await fail(p, 'event change', res)
      return graphResult((await res.json()) as GraphEvent)
    },
    async remove(token, externalId, etag) {
      const res = await call(f, p, `${GRAPH}/me/events/${encodeURIComponent(externalId)}`, { token, method: 'DELETE', headers: etag ? { 'if-match': etag } : {} })
      if (res.status === 412) throw new RemoteChanged(externalId)
      if (res.status === 404) return
      if (!res.ok) await fail(p, 'event delete', res)
    },
  }
}

export function providerApi(provider: SyncProvider, f: Fetch): ProviderApi {
  return provider === 'google' ? googleApi(f) : graphApi(f)
}

/** The account's address (Microsoft: /me; Google: from the id token). */
export async function graphAccountEmail(token: string, f: Fetch): Promise<string | null> {
  const res = await call(f, 'microsoft', `${GRAPH}/me?$select=mail,userPrincipalName`, { token })
  if (!res.ok) await fail('microsoft', 'profile read', res)
  const me = (await res.json()) as { mail?: string | null; userPrincipalName?: string | null }
  return me.mail ?? me.userPrincipalName ?? null
}
