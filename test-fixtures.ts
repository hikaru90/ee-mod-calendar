import type { CalendarDeps, CalendarMember } from './service'
import type { MemberRole, ModulePrivacyView } from 'eigen-sdk/official'
import { memoryCalendarStore } from './memory-store'
import { shell } from './published/shell'

/**
 * Deps over the in-memory store: Olga owns the company, Adam is an admin, Ana
 * and Ben are members. A fixed clock and sequential ids keep tests exact.
 */
export function fixture() {
  const store = memoryCalendarStore()
  const events: Array<{ type: string; principalId: string; payload: Record<string, unknown> }> = []
  const roles: Record<string, MemberRole> = { olga: 'owner', adam: 'admin', ana: 'member', ben: 'member' }
  let clock = Date.parse('2026-11-12T09:00:00Z')
  let ids = 0
  const members: CalendarMember[] = [
    { id: 'olga', name: 'Olga Owner', email: 'olga@example.com' },
    { id: 'adam', name: 'Adam Admin', email: 'adam@example.com' },
    { id: 'ana', name: 'Ana Lind', email: 'ana@example.com' },
    { id: 'ben', name: 'Ben Ode', email: 'ben@example.com' },
  ]
  /** Privacy mode as the admin set it (off by default, as on every company). */
  const privacy: { on: boolean; shown: string[] } = { on: false, shown: [] }
  const deps: CalendarDeps = {
    store,
    members: async () => members,
    roleOf: async (userId) => roles[userId] ?? null,
    privacy: async (viewerId) => privacyView(privacy, members, viewerId),
    // Like the core's host: an event this module does not publish (published/shell.ts) is refused.
    audit: async (e) => {
      if (!Object.hasOwn(shell.events, e.type)) throw new Error(`"${e.type}" is not in published/shell.ts, the core refuses it`)
      events.push(e)
    },
    now: () => new Date((clock += 1000)),
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
  }
  return {
    deps,
    store,
    events,
    /** Turns privacy mode on with these people shown (every other member is hidden), or off. */
    setPrivacy: (on: boolean, shown: string[] = []) => {
      privacy.on = on
      privacy.shown = shown
    },
  }
}

export const HIDDEN_PERSON = 'Hidden person'

/**
 * The core's privacy rule (`$lib/server/privacy/rule.ts`) over the fixture's people, as
 * `privacyOf(ctx).forViewer` answers it: off = every helper unchanged; on = every member not shown
 * (and not the viewer) is hidden, no email anywhere people are listed.
 */
export function privacyView(setting: { on: boolean; shown: readonly string[] }, people: readonly { id: string }[], viewerId: string | null): ModulePrivacyView {
  if (!setting.on) {
    return {
      on: false,
      isHidden: () => false,
      presentPeople: (list) => list.map((p) => ({ ...p })),
      visiblePeople: (list) => [...list],
      displayName: (p) => p.name || p.email || '',
      maskNames: (names) => new Map(names),
      imageOf: (_id, image) => image,
      maskPerson: (p) => p,
    }
  }
  const hidden = new Set(people.filter((p) => !setting.shown.includes(p.id) && p.id !== viewerId).map((p) => p.id))
  const isHidden = (id: string) => hidden.has(id)
  return {
    on: true,
    isHidden,
    presentPeople: (list) => list.filter((p) => !isHidden(p.id)).map((p) => ({ ...p, email: null })),
    visiblePeople: (list) => list.filter((p) => !isHidden(p.id)),
    displayName: (p) => (isHidden(p.id) ? HIDDEN_PERSON : p.name?.trim() || 'Unnamed'),
    maskNames: (names) => new Map([...names].map(([id, name]): [string, string] => [id, isHidden(id) ? HIDDEN_PERSON : name])),
    imageOf: (id, image) => (isHidden(id) ? null : image),
    maskPerson: (p) => (isHidden(p.id) ? { ...p, name: HIDDEN_PERSON, ...(p.image === undefined ? {} : { image: null }) } : p),
  }
}

export const user = (userId: string) => ({ kind: 'user' as const, userId })
export const agent = { kind: 'agent' as const, id: 'orchestrator' }

/** A timed event in Berlin on a November 2026 day (CET, UTC+1). */
export const timed = (day: string, from: string, to: string, over: Record<string, unknown> = {}) => ({
  title: 'Planning',
  allDay: false,
  start: `${day}T${from}`,
  end: `${day}T${to}`,
  timeZone: 'Europe/Berlin',
  ...over,
})
