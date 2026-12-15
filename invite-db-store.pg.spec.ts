import type { InviteRow } from './invite-store'
import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CalendarDb } from './db'
import * as schema from './schema'
import { applyCalendarMigrations } from './pg-test-migrations'
import { dbInviteStore } from './invite-db-store'

/** The invitations table against real Postgres (migration 0252). Skipped without DATABASE_URL. */

const url = process.env.DATABASE_URL?.trim()

describe.skipIf(!url)('calendar invitations store (Postgres)', () => {
  let sql: postgres.Sql
  let db: CalendarDb
  const run = randomUUID()
  const [mailboxId, messageId] = [randomUUID(), randomUUID()]
  const row: InviteRow = {
    id: randomUUID(),
    memberId: `pg-spec-${run}`,
    uid: 'u-1',
    recurrenceId: '',
    sequence: 0,
    kind: 'invited',
    title: 'Planning',
    organizer: { email: 'mara@sender.example', name: null },
    startsAt: new Date('2026-11-19T14:00:00Z'),
    endsAt: new Date('2026-11-19T15:00:00Z'),
    allDay: false,
    rrule: null,
    mailboxId,
    messageId,
    proposalId: null,
    changedAt: new Date('2026-11-12T09:00:00.123Z'),
    pushedAt: null,
  }

  beforeAll(async () => {
    sql = postgres(url!, { prepare: false, max: 2, onnotice: () => {} })
    db = drizzle(sql, { schema })
    await applyCalendarMigrations(sql)
    await sql`insert into mailboxes (id, kind, group_id, created_by) values (${mailboxId}, 'shared', ${`g-${run}`}, 'pg-spec')`
    await sql`insert into inbox_messages (id, mailbox_id, folder, thread_id, "from", subject, snippet, received_at, size_bytes)
              values (${messageId}, ${mailboxId}, 'inbox', ${randomUUID()}, ${JSON.stringify({ name: null, address: 'mara@sender.example' })}::jsonb, 'x', '', now(), 10)`
  })
  afterAll(async () => {
    await sql`delete from mailboxes where id = ${mailboxId}`
    await sql.end()
  })

  it('one row per invitation and person; a change only from the version read; each change pushed once', async () => {
    const store = dbInviteStore(db)
    expect(await store.insert(row)).toBe(true)
    expect(await store.insert({ ...row, id: randomUUID() })).toBe(false)
    expect(await store.get(row.memberId, 'u-1', '')).toEqual(row)

    expect(await store.claimPush(row.id, row.changedAt, new Date())).toBe(true)
    expect(await store.claimPush(row.id, row.changedAt, new Date())).toBe(false)
    await store.releasePush(row.id, row.changedAt)
    expect(await store.claimPush(row.id, row.changedAt, new Date())).toBe(true)

    const moved: InviteRow = { ...row, sequence: 1, kind: 'moved', changedAt: new Date('2026-11-13T09:00:00Z') }
    expect(await store.replace(row, moved)).toBe(true)
    expect(await store.replace(row, moved)).toBe(false)
    expect(await store.claimPush(row.id, row.changedAt, new Date())).toBe(false)
    expect(await store.changedSince(row.memberId, new Date('2026-11-13T00:00:00Z'))).toEqual([moved])
    expect(await store.changedSince(row.memberId, new Date('2026-11-14T00:00:00Z'))).toEqual([])
  })
})
