import type { AttendeeRole, Rsvp, Visibility } from '../types'
import type { PulledGuest } from './store'
import { CalendarDate } from '@internationalized/date'
import { CalendarError, label } from '../errors'
import type { CalendarLabelKey } from '../error-messages'
import { CALENDAR_LIMITS } from '../types'
import { addDays, dayStart, isTimeZone, localOf } from '../time'
import { PROVIDER_LABEL, type Fetch, type SyncProvider } from './oauth'

/**
 * The two calendar APIs behind one shape (plan/calendar.md §6): an incremental pull (Google
 * `syncToken`, Graph `calendarView/delta`) and a push of one event (create / change / delete).
 * Repeating events arrive as their single occurrences (Google `singleEvents`, Graph calendarView),
 * so every pulled event is a plain event here. Pure HTTP mapping: no store, no tokens kept.
 *
 * Who a meeting is with comes along (the interaction ledger, meetings.ts): its organiser, its
 * guests (the provider's attendees without rooms and without the calendar's owner, who is the
 * member), the owner's own answer and the meeting's iCalendar UID. Nothing here mails anyone.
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
  /** The organiser's address (lower case) when someone other than the owner organises it; null: the owner does. */
  organizer: string | null
  /**
   * The meeting's iCalendar UID, the same in every attendee's calendar; for one instance of a
   * Google series (whose instances share the series' UID) `<UID>#<instance start, ISO>`, the shape
   * an invitation for one instance gets (ics-read.ts RECURRENCE-ID). Microsoft gives each instance its own.
   */
  icalUid: string | null
  /** The owner's own answer; null when they organise it (or the provider does not list them). */
  ownerRsvp: Rsvp | null
  /** The guests: no room or other resource, not the owner, not the organiser. */
  guests: PulledGuest[]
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

/**
 * What mapping needs: the member's zone (all-day events carry none), now (the first read's window)
 * and the connected account's address, lower case (Microsoft marks no attendee as the calendar's
 * owner, so the owner's own entry is told by its address; Google marks it `self`).
 */
export type PullContext = { zone: string; now: Date; account: string | null }

/** How far back the first full read reaches, and (Graph) how far ahead the view runs. */
export const PULL_WINDOW = { pastDays: 30, futureDays: 365 }

async function call(f: Fetch, provider: SyncProvider, url: string, init: RequestInit & { token: string }): Promise<Response> {
  const { token, headers, ...rest } = init
  const res = await f(url, { ...rest, headers: { accept: 'application/json', authorization: `Bearer ${token}`, ...(headers ?? {}) } })
  return res
}

async function fail(provider: SyncProvider, what: CalendarLabelKey, res: Response): Promise<never> {
  let detail: string
  try {
    const body = (await res.json()) as { error?: { message?: unknown; code?: unknown } | string }
    const e = body.error
    detail = typeof e === 'string' ? e : typeof e?.message === 'string' ? e.message.slice(0, 200) : ''
  } catch {
    detail = '' // no JSON body: the status alone
  }
  throw new CalendarError('upstream', detail ? 'calendar_err_provider_failed_detail' : 'calendar_err_provider_failed', { provider: PROVIDER_LABEL[provider], what: label(what), status: res.status, ...(detail ? { detail } : {}) })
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

/** An address as the guest model keeps it (lower case); null for an entry without one. */
const addressOf = (raw: unknown): string | null => (typeof raw === 'string' && raw.trim() !== '' ? raw.trim().toLowerCase() : null)

const nameOf = (raw: unknown): string | null => (typeof raw === 'string' && raw.trim() !== '' ? raw.trim().slice(0, CALENDAR_LIMITS.attendeeName) : null)

/** A provider's answer in the guest model's terms; an answer outside the provider's documented set fails loud. */
function rsvpOf(provider: SyncProvider, table: Readonly<Record<string, Rsvp>>, raw: unknown): Rsvp {
  // No answer recorded is no answer yet.
  if (raw === undefined || raw === null) return 'needs_action'
  if (typeof raw === 'string' && Object.hasOwn(table, raw)) return table[raw]!
  throw new CalendarError('upstream', 'calendar_err_provider_rsvp', { provider: PROVIDER_LABEL[provider], got: JSON.stringify(raw).slice(0, 60) })
}

/** Guests in the provider's order, each address once. */
function uniqueGuests(list: PulledGuest[]): PulledGuest[] {
  const seen = new Set<string>()
  const out: PulledGuest[] = []
  for (const g of list) {
    if (seen.has(g.email)) continue
    seen.add(g.email)
    out.push(g)
  }
  return out
}

// ── Google Calendar API v3 ──────────────────────────────────────────────────────

const GOOGLE_EVENTS = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'

type GoogleTime = { dateTime?: string; date?: string; timeZone?: string }
/** Events resource `attendees[]` / `organizer` (Calendar API v3). */
type GooglePerson = {
  email?: string
  displayName?: string
  self?: boolean
  organizer?: boolean
  resource?: boolean
  optional?: boolean
  responseStatus?: string
}
type GoogleEvent = {
  id: string
  iCalUID?: string
  recurringEventId?: string
  originalStartTime?: GoogleTime
  organizer?: GooglePerson
  attendees?: GooglePerson[]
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

const GOOGLE_RSVP: Readonly<Record<string, Rsvp>> = { needsAction: 'needs_action', accepted: 'accepted', declined: 'declined', tentative: 'tentative' }

/** Who a Google meeting is with: organiser, guests (no rooms, not the owner), the owner's answer, its UID. */
function googleMeeting(e: GoogleEvent, timeZone: string): Pick<RemoteEvent, 'organizer' | 'icalUid' | 'ownerRsvp' | 'guests'> {
  const organizerSelf = e.organizer?.self === true
  const organizer = organizerSelf ? null : addressOf(e.organizer?.email)
  const people = e.attendees ?? []
  const self = people.find((a) => a.self === true)
  const guests = uniqueGuests(
    people
      .filter((a) => a.self !== true && a.resource !== true && a.organizer !== true)
      .flatMap((a): PulledGuest[] => {
        const email = addressOf(a.email)
        if (email === null || email === organizer) return []
        const role: AttendeeRole = a.optional === true ? 'optional' : 'required'
        return [{ email, name: nameOf(a.displayName), role, rsvp: rsvpOf('google', GOOGLE_RSVP, a.responseStatus) }]
      }),
  )
  let icalUid = typeof e.iCalUID === 'string' && e.iCalUID !== '' ? e.iCalUID : null
  if (icalUid !== null && e.recurringEventId && e.originalStartTime) {
    // Every instance of a Google series carries the series' UID: the instance start tells them apart.
    const o = e.originalStartTime
    const at = typeof o.date === 'string' ? dayStart(dayOf(o.date), zoneOr(o.timeZone, timeZone)) : date(o.dateTime)
    if (!at) throw new CalendarError('upstream', 'calendar_err_google_instance', { id: e.id })
    icalUid = `${icalUid}#${at.toISOString()}`
  }
  return {
    organizer,
    icalUid,
    ownerRsvp: organizerSelf || !self ? null : rsvpOf('google', GOOGLE_RSVP, self.responseStatus),
    guests,
  }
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
    ...googleMeeting(e, timeZone),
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
    organizer: null,
    icalUid: null,
    ownerRsvp: null,
    guests: [],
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
      if (!res.ok) await fail(p, 'calendar_label_op_event_list', res)
      const body = (await res.json()) as { items?: GoogleEvent[]; nextPageToken?: string; nextSyncToken?: string }
      const events = (body.items ?? []).map((e) => mapGoogleEvent(e, ctx)).filter((e): e is RemoteEvent => e !== null)
      if (body.nextPageToken) {
        // An incremental read with more pages: Google wants the page token with the same syncToken.
        if (sync) return { events, next: { kind: 'sync', value: `${sync.syncToken}|page:${body.nextPageToken}` }, done: false }
        return { events, next: { kind: 'page', value: body.nextPageToken }, done: false }
      }
      if (!body.nextSyncToken) throw new CalendarError('upstream', 'calendar_err_google_no_token')
      return { events, next: { kind: 'sync', value: body.nextSyncToken }, done: true }
    },
    async get(token, externalId, ctx) {
      const res = await call(f, p, `${GOOGLE_EVENTS}/${encodeURIComponent(externalId)}`, { token })
      if (res.status === 404 || res.status === 410) return null
      if (!res.ok) await fail(p, 'calendar_label_op_event_read', res)
      return mapGoogleEvent((await res.json()) as GoogleEvent, ctx)
    },
    async create(token, ev) {
      const res = await call(f, p, GOOGLE_EVENTS, { token, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(googleBody(ev)) })
      if (!res.ok) await fail(p, 'calendar_label_op_event_create', res)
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
      if (!res.ok) await fail(p, 'calendar_label_op_event_change', res)
      return pushResult((await res.json()) as GoogleEvent)
    },
    async remove(token, externalId, etag) {
      const res = await call(f, p, `${GOOGLE_EVENTS}/${encodeURIComponent(externalId)}`, { token, method: 'DELETE', headers: etag ? { 'if-match': etag } : {} })
      if (res.status === 412) throw new RemoteChanged(externalId)
      if (res.status === 404 || res.status === 410) return
      if (!res.ok) await fail(p, 'calendar_label_op_event_delete', res)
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
/** Graph `recipient` / `attendee` (v1.0): the attendee's answer is `status`, its kind `type` (required, optional, resource). */
type GraphRecipient = { emailAddress?: { name?: string; address?: string } }
type GraphAttendee = GraphRecipient & { type?: string; status?: { response?: string } }
type GraphEvent = {
  id: string
  iCalUId?: string
  isOrganizer?: boolean
  organizer?: GraphRecipient
  attendees?: GraphAttendee[]
  /** The calendar owner's own answer. */
  responseStatus?: { response?: string }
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

/** `responseStatus.response`; `organizer` marks the organiser's own entry (left out of the guests). */
const GRAPH_RSVP: Readonly<Record<string, Rsvp>> = {
  none: 'needs_action',
  notResponded: 'needs_action',
  accepted: 'accepted',
  tentativelyAccepted: 'tentative',
  declined: 'declined',
  organizer: 'accepted',
}

const GRAPH_ROLE: Readonly<Record<string, AttendeeRole>> = { required: 'required', optional: 'optional' }

/** Who a Microsoft meeting is with: organiser, guests (no rooms, not the owner), the owner's answer, its UID. */
function graphMeeting(e: GraphEvent, ctx: PullContext): Pick<RemoteEvent, 'organizer' | 'icalUid' | 'ownerRsvp' | 'guests'> {
  const organizerSelf = e.isOrganizer === true
  const organizer = organizerSelf ? null : addressOf(e.organizer?.emailAddress?.address)
  const people = e.attendees ?? []
  if (people.length > 0 && ctx.account === null) {
    throw new CalendarError('upstream', 'calendar_err_microsoft_account')
  }
  const guests = uniqueGuests(
    people.flatMap((a): PulledGuest[] => {
      if (a.type === 'resource' || a.status?.response === 'organizer') return []
      const email = addressOf(a.emailAddress?.address)
      if (email === null || email === ctx.account || email === organizer) return []
      const role = a.type === undefined ? 'required' : GRAPH_ROLE[a.type]
      if (!role) throw new CalendarError('upstream', 'calendar_err_microsoft_type', { got: JSON.stringify(a.type).slice(0, 60) })
      return [{ email, name: nameOf(a.emailAddress?.name), role, rsvp: rsvpOf('microsoft', GRAPH_RSVP, a.status?.response) }]
    }),
  )
  const own = e.responseStatus?.response
  return {
    organizer,
    icalUid: typeof e.iCalUId === 'string' && e.iCalUId !== '' ? e.iCalUId : null,
    ownerRsvp: organizerSelf || own === 'organizer' || own === undefined ? null : rsvpOf('microsoft', GRAPH_RSVP, own),
    guests,
  }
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
    ...graphMeeting(e, ctx),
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
        await fail(p, 'calendar_label_op_event_list', res)
      }
      const body = (await res.json()) as { value?: GraphEvent[]; '@odata.nextLink'?: string; '@odata.deltaLink'?: string }
      const events = (body.value ?? []).map((e) => mapGraphEvent(e, ctx)).filter((e): e is RemoteEvent => e !== null)
      if (body['@odata.nextLink']) return { events, next: { kind: 'page', value: body['@odata.nextLink'] }, done: false }
      if (!body['@odata.deltaLink']) throw new CalendarError('upstream', 'calendar_err_microsoft_no_delta')
      return { events, next: { kind: 'sync', value: body['@odata.deltaLink'] }, done: true }
    },
    async get(token, externalId, ctx) {
      const res = await call(f, p, `${GRAPH}/me/events/${encodeURIComponent(externalId)}`, { token, headers: prefer })
      if (res.status === 404) return null
      if (!res.ok) await fail(p, 'calendar_label_op_event_read', res)
      return mapGraphEvent((await res.json()) as GraphEvent, ctx)
    },
    async create(token, ev) {
      const res = await call(f, p, `${GRAPH}/me/events`, { token, method: 'POST', headers: { 'content-type': 'application/json', ...prefer }, body: JSON.stringify(graphBody(ev)) })
      if (!res.ok) await fail(p, 'calendar_label_op_event_create', res)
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
      if (!res.ok) await fail(p, 'calendar_label_op_event_change', res)
      return graphResult((await res.json()) as GraphEvent)
    },
    async remove(token, externalId, etag) {
      const res = await call(f, p, `${GRAPH}/me/events/${encodeURIComponent(externalId)}`, { token, method: 'DELETE', headers: etag ? { 'if-match': etag } : {} })
      if (res.status === 412) throw new RemoteChanged(externalId)
      if (res.status === 404) return
      if (!res.ok) await fail(p, 'calendar_label_op_event_delete', res)
    },
  }
}

export function providerApi(provider: SyncProvider, f: Fetch): ProviderApi {
  return provider === 'google' ? googleApi(f) : graphApi(f)
}

/** The account's address (Microsoft: /me; Google: from the id token). */
export async function graphAccountEmail(token: string, f: Fetch): Promise<string | null> {
  const res = await call(f, 'microsoft', `${GRAPH}/me?$select=mail,userPrincipalName`, { token })
  if (!res.ok) await fail('microsoft', 'calendar_label_op_profile_read', res)
  const me = (await res.json()) as { mail?: string | null; userPrincipalName?: string | null }
  return me.mail ?? me.userPrincipalName ?? null
}
