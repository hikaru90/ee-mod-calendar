import { afterEach, describe, expect, it } from 'vitest'
import { InMemoryActivationStore } from '$lib/kernel/modules'
import { bindPortActivations, clearPorts, providePort } from '$lib/module-host/ports'
import type { CallsScheduler } from '$lib/ports/calls'
import { liveCalendarCalls } from './calls-live'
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

async function withCalls(scheduler: CallsScheduler, on = true) {
  const activations = new InMemoryActivationStore()
  await activations.set('calls', on)
  bindPortActivations(activations)
  providePort('calls.scheduler', scheduler, 'calls')
}

afterEach(() => clearPorts())

describe('liveCalendarCalls (calls.scheduler port)', () => {
  it('books through Calls and checks who is in a call', async () => {
    await withCalls({
      book: async () => ({ ok: true, callId: 'c-1', invited: 2 }),
      canJoin: async (userId) => userId === 'ana',
      inviteGuests: async (_u, _c, input) => ({ ok: true, invited: input.guests.length }),
    })
    const calls = liveCalendarCalls()
    expect(await calls.book('ana', booking)).toEqual({ callId: 'c-1', invited: 2 })
    expect(await calls.canJoin('ana', 'c-1')).toBe(true)
    expect(await calls.canJoin('ben', 'c-1')).toBe(false)
    expect(await calls.invite('ana', 'c-1', { guests: ['x@y.example'], timeZone: 'Europe/Berlin' })).toEqual({ invited: 1 })
  })

  it('a Calls refusal is a CalendarError carrying Calls’ reason', async () => {
    await withCalls({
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

  it('refuses loudly when Calls is not there or switched off', async () => {
    const calls = liveCalendarCalls()
    bindPortActivations(new InMemoryActivationStore())
    await expect(calls.book('ana', booking)).rejects.toMatchObject({ code: 'port_unavailable' })
    await withCalls({ book: async () => ({ ok: true, callId: 'c', invited: 0 }), canJoin: async () => true }, false)
    await expect(calls.canJoin('ana', 'c')).rejects.toMatchObject({ code: 'port_unavailable' })
  })
})
