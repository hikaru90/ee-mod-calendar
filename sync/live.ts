import type { ConnectionsDeps } from './connections'
import type { ConflictLog, SyncPassResult } from './engine'

/**
 * Live wiring for calendar sync: the DB store over the app pool, the token seal from
 * TENANT_MASTER_KEY, the OAuth app settings from the os workload's env (read at use time, so
 * `ee secret set os …` takes effect on the next deploy without code), global fetch, the member's
 * zone, kernel events for connects and conflicts.
 */

let depsPromise: Promise<ConnectionsDeps> | null = null

export function syncDeps(): Promise<ConnectionsDeps> {
  depsPromise ??= (async (): Promise<ConnectionsDeps> => {
    const { appSql, createScopedDrizzle } = await import('$lib/server/db')
    const { env } = await import('$lib/server/env/private-env')
    const { normalizeAuthOrigin } = await import('$lib/server/auth')
    const { dbSyncStore } = await import('./db-store')
    const { tokenSeal } = await import('./seal')
    const { timeZoneFor } = await import('../live')
    const { appKernel } = await import('$lib/server/boot')
    const { emitKernelEvent } = await import('$lib/kernel/events')
    const { moduleSource } = await import('$lib/kernel/cloudevents')
    const audit: ConnectionsDeps['audit'] = async ({ type, principalId, payload }) => {
      const kernel = await appKernel()
      await emitKernelEvent(kernel.eventSink, { type, principalId, source: moduleSource('calendar'), payload })
    }
    const store = dbSyncStore(createScopedDrizzle(appSql))
    const envRecord = env as unknown as Record<string, string | undefined>
    return {
      store,
      get seal() {
        return tokenSeal(env.TENANT_MASTER_KEY)
      },
      fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) }),
      get env() {
        return envRecord
      },
      get origin() {
        return normalizeAuthOrigin(env.ORIGIN)
      },
      zoneOf: timeZoneFor,
      conflict: async (entry: ConflictLog) => {
        // Both sides' stamps, ids only (never titles): the newer one was kept.
        console.info('[calendar-sync] conflict', entry)
        const c = await store.connection(entry.connectionId)
        if (c) await audit({ type: 'calendar.sync_conflict', principalId: c.memberId, payload: { ...entry } })
      },
      audit,
    }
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

let running: Promise<SyncPassResult> | null = null

/**
 * The module tick (every minute on the job-queue tick, while Calendar is on): starts one bounded
 * pass in the background when none runs — never holds the tick for the providers' round trips.
 */
export async function calendarSyncTick(): Promise<void> {
  if (running) return
  running = (async () => {
    const { syncDue } = await import('./engine')
    return syncDue(await syncDeps())
  })()
  running
    .then((r) => {
      if (r.connections > 0) console.info('[calendar-sync] pass', r)
    })
    .catch((err: unknown) => console.error('[calendar-sync] pass failed', { message: err instanceof Error ? err.message : String(err) }))
    .finally(() => {
      running = null
    })
}
