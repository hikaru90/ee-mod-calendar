import type { ConnectionRow, OutboxRow, SyncedEventRow, SyncStore } from './store'
import { and, asc, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm'
import { calendarConnections, calendarEvents, calendarOauthStates, calendarSyncOutbox } from '$lib/server/db/calendar.schema'
import type { AppDatabase } from '$lib/server/db/context'

/** SyncStore over Postgres (migration 0235; company-level tables, no RLS: the services decide). */

const toEvent = (r: typeof calendarEvents.$inferSelect): SyncedEventRow => ({
  ...r,
  exdates: (r.exdates as unknown[]).map((v) => (v instanceof Date ? v : new Date(String(v)))),
})

export function dbSyncStore(db: AppDatabase): SyncStore {
  return {
    async connectionsOf(memberId) {
      return (await db
        .select()
        .from(calendarConnections)
        .where(eq(calendarConnections.memberId, memberId))
        .orderBy(asc(calendarConnections.createdAt))) as ConnectionRow[]
    },
    async connection(id) {
      const [r] = await db.select().from(calendarConnections).where(eq(calendarConnections.id, id)).limit(1)
      return (r as ConnectionRow | undefined) ?? null
    },
    async connectionsWithLegacyTokens() {
      return (await db.select().from(calendarConnections).where(isNotNull(calendarConnections.refreshTokenSealed))) as ConnectionRow[]
    },
    async dueConnections(limit) {
      return (await db
        .select()
        .from(calendarConnections)
        .where(eq(calendarConnections.status, 'active'))
        .orderBy(sql`${calendarConnections.lastSyncAt} asc nulls first`)
        .limit(limit)) as ConnectionRow[]
    },
    async saveConnection(row) {
      const { id: _id, createdAt: _c, memberId: _m, provider: _p, ...replace } = row
      const [out] = await db
        .insert(calendarConnections)
        .values(row)
        .onConflictDoUpdate({ target: [calendarConnections.memberId, calendarConnections.provider], set: replace })
        .returning({ id: calendarConnections.id })
      return out!.id
    },
    async updateConnection(id, patch) {
      const out = await db.update(calendarConnections).set(patch).where(eq(calendarConnections.id, id)).returning({ id: calendarConnections.id })
      if (out.length === 0) throw new Error(`calendar connection ${id} not found`)
    },
    async deleteConnection(id) {
      await db.transaction(async (tx) => {
        await tx
          .update(calendarEvents)
          .set({ syncConnectionId: null, syncExternalId: null, syncEtag: null, syncRemoteUpdatedAt: null })
          .where(eq(calendarEvents.syncConnectionId, id))
        await tx.delete(calendarConnections).where(eq(calendarConnections.id, id))
      })
    },
    async putState(row) {
      await db.delete(calendarOauthStates).where(lt(calendarOauthStates.expiresAt, new Date()))
      await db.insert(calendarOauthStates).values(row)
    },
    async takeState(state, now) {
      const [r] = await db.delete(calendarOauthStates).where(eq(calendarOauthStates.state, state)).returning()
      return r && r.expiresAt > now ? r : null
    },
    async enqueue(row) {
      await db.insert(calendarSyncOutbox).values(row)
    },
    async outbox(connectionId, limit) {
      return (await db
        .select()
        .from(calendarSyncOutbox)
        .where(eq(calendarSyncOutbox.connectionId, connectionId))
        .orderBy(asc(calendarSyncOutbox.createdAt), asc(calendarSyncOutbox.id))
        .limit(limit)) as OutboxRow[]
    },
    async dropOutbox(ids) {
      if (ids.length === 0) return
      await db.delete(calendarSyncOutbox).where(inArray(calendarSyncOutbox.id, [...ids]))
    },
    async pendingFor(connectionId, eventId) {
      return (await db
        .select()
        .from(calendarSyncOutbox)
        .where(and(eq(calendarSyncOutbox.connectionId, connectionId), eq(calendarSyncOutbox.eventId, eventId), eq(calendarSyncOutbox.op, 'upsert')))) as OutboxRow[]
    },
    async eventBySync(connectionId, externalId) {
      const [r] = await db
        .select()
        .from(calendarEvents)
        .where(and(eq(calendarEvents.syncConnectionId, connectionId), eq(calendarEvents.syncExternalId, externalId)))
        .limit(1)
      return r ? toEvent(r) : null
    },
    async getEvent(id) {
      const [r] = await db.select().from(calendarEvents).where(eq(calendarEvents.id, id)).limit(1)
      return r ? toEvent(r) : null
    },
    async insertEvent(row) {
      await db.insert(calendarEvents).values(row)
    },
    async updateEvent(id, patch) {
      const out = await db.update(calendarEvents).set(patch).where(eq(calendarEvents.id, id)).returning({ id: calendarEvents.id })
      if (out.length === 0) throw new Error(`calendar event ${id} not found`)
    },
    async deleteEvent(id) {
      await db.delete(calendarEvents).where(eq(calendarEvents.id, id))
    },
  }
}
