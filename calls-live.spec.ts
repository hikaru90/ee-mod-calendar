import { describe, expect, it } from 'vitest'
import { officialTestContext } from 'eigen-sdk/official/test-kernel'
import type { CallsScheduler } from './calls-port'
import { liveCalendarCalls } from './calls-live'
import { bindCalendarContext } from './context'
import { CalendarError } from './errors'

/** Calendar ↔ Calls through the calls.scheduler port (plan/phase-module-releases.md §11). */
const booking = {
  title: 'Sync',
  startsAt: new Date('2026-12-01T10:00:00Z'),
  durationMinutes: 30,
  memberIds: ['ben'],
  guests: [],
  timeZone: 'Europe/Berlin',
  externalUrl: null,
}

/** The module's context with Calls' port provided (or none: Calls not there or switched off). */
function withCalls(scheduler: Partial<CallsScheduler> | null) {
  bindCalendarContext(officialTestContext({ moduleId: 'calendar', ports: scheduler ? { 'calls.scheduler': scheduler } : {} }))
}

describe('liveCalendarCalls (calls.scheduler port)', () => {
  it('books through Calls and checks who is in a call', async () => {
    withCalls({
      book: async () => ({ ok: true, callId: 'c-1', invited: 2 }),
      canJoin: async (userId) => userId === 'ana',
      inviteGuests: async (_u, _c, input) => ({ ok: true, invited: input.guests.length }),
      reschedule: async () => ({ ok: true }),
      cancel: async () => ({ ok: true }),
    })
    const calls = liveCalendarCalls()
    expect(await calls.book('ana', booking)).toEqual({ callId: 'c-1', invited: 2 })
    expect(await calls.canJoin('ana', 'c-1')).toBe(true)
    expect(await calls.canJoin('ben', 'c-1')).toBe(false)
    expect(await calls.invite('ana', 'c-1', { guests: ['x@y.example'], timeZone: 'Europe/Berlin' })).toEqual({ invited: 1 })
  })

  it('a Calls refusal is a CalendarError carrying Calls’ reason', async () => {
    withCalls({
      book: async () => ({ ok: false, code: 'conflict', message: 'That room is taken.' }),
      canJoin: async () => false,
      inviteGuests: async () => ({ ok: false, code: 'forbidden', message: 'Not your meeting.' }),
    })
    const err = await liveCalendarCalls()
      .book('ana', booking)
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(CalendarError)
    expect(err).toMatchObject({ code: 'invalid', message: 'Calls: That room is taken.' })
  })

  it('moves and calls off a meeting through Calls; a refusal carries Calls’ reason (wishes f44d2867, 20c4a0ab)', async () => {
    const seen: unknown[] = []
    withCalls({
      reschedule: async (userId, callId, input) => {
        seen.push(['reschedule', userId, callId, input])
        return callId === 'c-1' ? { ok: true } : { ok: false, code: 'conflict', message: 'The call has started.' }
      },
      cancel: async (userId, callId) => {
        seen.push(['cancel', userId, callId])
        if (callId === 'c-1') return { ok: true }
        if (callId === 'c-2') return { ok: false, code: 'conflict', message: 'The call has ended.' }
        if (callId === 'c-3') return { ok: false, code: 'forbidden', message: 'Not your meeting.' }
        return { ok: false, code: 'unavailable', message: 'Calls is down.' }
      },
    })
    const calls = liveCalendarCalls()
    const move = { startsAt: new Date('2026-12-02T10:00:00Z'), durationMinutes: 45, timeZone: 'Europe/Berlin' }
    await calls.reschedule('ana', 'c-1', move)
    expect(await calls.cancel('ana', 'c-1')).toBe('cancelled')
    expect(seen).toEqual([['reschedule', 'ana', 'c-1', move], ['cancel', 'ana', 'c-1']])
    await expect(calls.reschedule('ana', 'c-2', move)).rejects.toMatchObject({ code: 'invalid', message: 'Calls: The call has started.' })
    // Already over, or a colleague's meeting only linked: nothing of theirs to call off.
    expect(await calls.cancel('ana', 'c-2')).toBe('not_planned')
    expect(await calls.cancel('ana', 'c-3')).toBe('not_theirs')
    await expect(calls.cancel('ana', 'c-4')).rejects.toMatchObject({ code: 'upstream', message: 'Calls: Calls is down.' })
  })

  it('reads a call’s recap and transcript through Calls as the person; what Calls keeps from them reads as not readable', async () => {
    const line = { kind: 'speech' as const, at: '2026-11-16T09:01:00Z', speakerName: 'Ana', text: 'Hallo', image: false }
    withCalls({
      recap: async (userId, callId) =>
        callId === 'gone' ? { ok: false, code: 'not_found', message: 'call not found' } : { ok: true, title: 'Sync', recap: userId === 'ana' ? 'We agreed.' : null },
      transcript: async (userId) => (userId === 'ana' ? { ok: true, lines: [line] } : { ok: false, code: 'forbidden', message: 'only who joined' }),
    })
    const calls = liveCalendarCalls()
    expect(await calls.notes('ana', 'c-1')).toEqual({ recap: { readable: true, text: 'We agreed.' }, transcript: { readable: true, lines: [line] } })
    expect(await calls.notes('ben', 'c-1')).toEqual({ recap: { readable: true, text: null }, transcript: { readable: false } })
    await expect(calls.notes('ana', 'gone')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('refuses loudly when Calls is not there or switched off (the host gives no port: port_unavailable)', async () => {
    const calls = liveCalendarCalls()
    withCalls(null)
    await expect(calls.book('ana', booking)).rejects.toMatchObject({ code: 'port_unavailable' })
    await expect(calls.canJoin('ana', 'c')).rejects.toMatchObject({ code: 'port_unavailable' })
  })
})
