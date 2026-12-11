import type { InviteStore } from './invite-store'
import { and, desc, eq, gte, isNull } from 'drizzle-orm'
import { calendarMailInvites as t } from '$lib/server/db/calendar.schema'
import type { AppDatabase } from '$lib/server/db/context'

/** InviteStore over Postgres (company-level table, migration 0252). */
export function dbInviteStore(db: AppDatabase): InviteStore {
  return {
    async get(memberId, uid, recurrenceId) {
      const [r] = await db
        .select()
        .from(t)
        .where(and(eq(t.memberId, memberId), eq(t.uid, uid), eq(t.recurrenceId, recurrenceId)))
        .limit(1)
      return r ?? null
    },
    async insert(row) {
      const out = await db
        .insert(t)
        .values(row)
        .onConflictDoNothing({ target: [t.memberId, t.uid, t.recurrenceId] })
        .returning({ id: t.id })
      return out.length > 0
    },
    async replace(was, next) {
      const { id, ...set } = next
      if (id !== was.id) throw new Error(`calendar invite ${was.id} can't become ${id}`)
      const out = await db
        .update(t)
        .set(set)
        .where(and(eq(t.id, was.id), eq(t.sequence, was.sequence), eq(t.kind, was.kind)))
        .returning({ id: t.id })
      return out.length > 0
    },
    async setProposal(id, proposalId) {
      const out = await db.update(t).set({ proposalId }).where(eq(t.id, id)).returning({ id: t.id })
      if (out.length === 0) throw new Error(`calendar invite ${id} not found`)
    },
    async forProposal(proposalId) {
      const [r] = await db.select().from(t).where(eq(t.proposalId, proposalId)).limit(1)
      return r ?? null
    },
    async claimPush(id, changedAt, at) {
      const out = await db
        .update(t)
        .set({ pushedAt: at })
        .where(and(eq(t.id, id), eq(t.changedAt, changedAt), isNull(t.pushedAt)))
        .returning({ id: t.id })
      return out.length > 0
    },
    async releasePush(id, changedAt) {
      await db.update(t).set({ pushedAt: null }).where(and(eq(t.id, id), eq(t.changedAt, changedAt)))
    },
    async changedSince(memberId, since) {
      return db
        .select()
        .from(t)
        .where(and(eq(t.memberId, memberId), gte(t.changedAt, since)))
        .orderBy(desc(t.changedAt))
    },
  }
}
