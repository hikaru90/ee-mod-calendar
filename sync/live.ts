import type { ConnectionsDeps } from './connections'
import type { ConflictLog, SyncPassResult } from './engine'
import { auditOf, keysOf } from 'eigen-sdk/official'
import { calendarContext } from '../context'
import { calendarDb } from '../db'

/**
 * Live wiring for calendar sync, through the SDK context: the DB store on the module's own connection, the host OAuth service's client for
 * Calendar (tokens, refresh: plan/phase-seo-modules.md S5), global fetch, the member's zone, kernel
 * events for connects and conflicts (with the member who caused them). Before the deps are handed out, the tokens calendar stored
 * itself before the host service are moved into host grants (once; a failure fails loud and is
 * retried on the next use).
 */

let depsPromise: Promise<ConnectionsDeps> | null = null

export function syncDeps(): Promise<ConnectionsDeps> {
  depsPromise ??= (async (): Promise<ConnectionsDeps> => {
    const ctx = calendarContext()
    const { dbSyncStore } = await import('./db-store')
    const { tokenSeal, TOKEN_KEY_PURPOSE } = await import('./seal')
    const { calendarOAuth } = await import('./oauth-client')
    const { importLegacyTokens } = await import('./connections')
    const { timeZoneFor } = await import('../live')
    const { reportingSyncStore } = await import('../meetings')
    const { liveMeetingReporter } = await import('../meetings-live')
    const events = auditOf(ctx)
    const audit: ConnectionsDeps['audit'] = ({ type, principalId, payload }) => events.emit({ type, principalId, payload })
    // A pulled change or delete is reported to the core's interaction ledger like a local one (meetings.ts).
    const store = reportingSyncStore(dbSyncStore(calendarDb(ctx)), liveMeetingReporter())
    const deps: ConnectionsDeps = {
      store,
      oauth: calendarOAuth(),
      fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) }),
      zoneOf: timeZoneFor,
      conflict: async (entry: ConflictLog) => {
        // Both sides' stamps, ids only (never titles): the newer one was kept.
        console.info('[calendar-sync] conflict', entry)
        const c = await store.connection(entry.connectionId)
        if (c) await audit({ type: 'calendar.sync_conflict', principalId: c.memberId, payload: { ...entry } })
      },
      audit,
    }
    if ((await store.connectionsWithLegacyTokens()).length > 0) {
      const moved = await importLegacyTokens(deps, tokenSeal(await keysOf(ctx).legacyKey(TOKEN_KEY_PURPOSE)))
      if (moved > 0) console.info('[calendar-sync] moved calendar tokens into the host OAuth service', { connections: moved })
    }
    return deps
  })().catch((err) => {
    depsPromise = null
    throw err
  })
  return depsPromise
}

/** The service hook (CalendarDeps.sync) over the same store. */
export async function syncHook() {
  const { outboxHook } = await import('./engine')
  return outboxHook((await syncDeps()).store)
}

let running: Promise<SyncPassResult | null> | null = null

/**
 * The module tick (every minute on the job-queue tick, while Calendar is on): starts one bounded
 * pass in the background when none runs — never holds the tick for the providers' round trips.
 * After the sync pass, the interaction ledger's daily pass (meetings-live.ts meetingHorizonTick:
 * repeating meetings carried on a year ahead); either failing is logged and never stops the other.
 */
export async function calendarSyncTick(): Promise<void> {
  if (running) return
  running = (async () => {
    let result: SyncPassResult | null = null
    try {
      const { syncDue } = await import('./engine')
      result = await syncDue(await syncDeps())
      if (result.connections > 0) console.info('[calendar-sync] pass', result)
    } catch (err) {
      console.error('[calendar-sync] pass failed', { message: err instanceof Error ? err.message : String(err) })
    }
    try {
      await (await import('../meetings-live')).meetingHorizonTick()
    } catch (err) {
      console.error('[calendar] interaction ledger: the daily pass failed (interactions.backfill repairs it)', {
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return result
  })()
  void running.finally(() => {
    running = null
  })
}
