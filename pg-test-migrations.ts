import type postgres from 'postgres'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The Postgres specs (`*.pg.spec.ts`) run on the core's test DB, where calendar's tables are the
 * ones core migrations made (company schema). This repo's own migrations (migrations/, journal
 * order) are applied to them there, as the host's module migration runner applies them after it
 * adopted the tables: each statement split on `--> statement-breakpoint`, a tag recorded once applied
 * (calendar_spec_migrations, the specs' own bookkeeping), so every spec file and every later run
 * skips it. One transaction under an advisory lock: spec files run in parallel. Test-only.
 */

const MIGRATIONS = join(import.meta.dirname, 'migrations')

export async function applyCalendarMigrations(sql: postgres.Sql): Promise<void> {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] }
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('ee-mod-calendar spec migrations'))`
    await tx`CREATE TABLE IF NOT EXISTS calendar_spec_migrations (tag text PRIMARY KEY)`
    const done = new Set((await tx<{ tag: string }[]>`SELECT tag FROM calendar_spec_migrations`).map((r) => r.tag))
    for (const { tag } of journal.entries) {
      if (done.has(tag)) continue
      const statements = readFileSync(join(MIGRATIONS, `${tag}.sql`), 'utf8')
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
      for (const statement of statements) await tx.unsafe(statement)
      await tx`INSERT INTO calendar_spec_migrations (tag) VALUES (${tag})`
    }
  })
}
