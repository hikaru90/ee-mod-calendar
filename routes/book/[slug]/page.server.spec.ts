import type { CalendarCallsPort } from '../../../event-calls'
import { describe, expect, it } from 'vitest'
import { bindTestPageActions, bindTestPageHost } from 'eigen-sdk/official/test-kernel'
import { createBookingPage } from '../../../booking'
import { memoryBookingStore } from '../../../booking-store'
import { createMemoryRateLimiter } from '../../../rate-limit'
import { fixture, user } from '../../../test-fixtures'
import { _deps, actions, load } from './+page.server'

/** The public booking page (Contribute 70ec4809): never cached, unknown slugs show nothing, rate-limited per visitor. */

const SLUG = 'slug-of-ana-0123456789'

// The error and refusal shapes come from the SDK's page host (the core's in the app).
bindTestPageHost()
bindTestPageActions()

async function setup() {
  const f = fixture()
  const calls: CalendarCallsPort = {
    book: async (_u, input) => ({ callId: 'call-1', invited: input.guests.length }),
    canJoin: async () => true,
    invite: async (_u, _c, input) => ({ invited: input.guests.length }),
    reschedule: async () => {},
    cancel: async () => 'cancelled' as const,
    notes: async () => ({ recap: { readable: false as const }, transcript: { readable: false as const } }),
  }
  f.deps.calls = calls
  const d = { calendar: f.deps, bookings: memoryBookingStore(), newSlug: () => SLUG }
  _deps.booking = async () => d
  _deps.views = createMemoryRateLimiter({ limit: 2, windowMs: 60_000 })
  _deps.books = createMemoryRateLimiter({ limit: 1, windowMs: 60_000 })
  await createBookingPage(d, user('ana'), { title: 'Intro', durationMinutes: 30, windows: [{ weekday: 0, start: '10:00', end: '11:00' }], timeZone: 'Europe/Berlin' })
}

const run = async (slug: string) => {
  const headers: Record<string, string> = {}
  const data = (await load({ params: { slug }, setHeaders: (h: Record<string, string>) => Object.assign(headers, h), getClientAddress: () => '1.2.3.4' } as never)) as {
    view: { slots: string[] } | null
    limited: boolean
  }
  return { data, headers }
}

const book = (fields: Record<string, string>) => {
  const body = new FormData()
  for (const [k, v] of Object.entries(fields)) body.set(k, v)
  return actions.book({ params: { slug: SLUG }, request: new Request('http://x/book', { method: 'POST', body }), getClientAddress: () => '1.2.3.4' } as never)
}

describe('/book/[slug]', () => {
  it('shows the free slots, never cached; an unknown slug shows nothing; too many looks are limited', async () => {
    await setup()
    const { data, headers } = await run(SLUG)
    // Mondays 10–11 Berlin, two weeks ahead (the default horizon).
    expect(data.view?.slots).toEqual(['2026-11-16T09:00:00.000Z', '2026-11-16T09:30:00.000Z', '2026-11-23T09:00:00.000Z', '2026-11-23T09:30:00.000Z'])
    expect(headers['cache-control']).toBe('no-store')
    expect((await run('unknown-slug-0123456789')).data.view).toBeNull()
    expect((await run(SLUG)).data).toMatchObject({ view: null, limited: true })
  })

  it('books a slot; a second booking from the same visitor within the window is refused', async () => {
    await setup()
    expect(await book({ start: '2026-11-16T09:00:00.000Z', name: 'Mara', email: 'mara@client.example' })).toEqual({
      booked: { start: '2026-11-16T09:00:00.000Z', end: '2026-11-16T09:30:00.000Z', email: 'mara@client.example' },
    })
    expect(await book({ start: '2026-11-16T09:30:00.000Z', name: 'Mara', email: 'mara@client.example' })).toMatchObject({ status: 429 })
  })
})
