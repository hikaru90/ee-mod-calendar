import type { OfficialModuleContext } from 'eigen-sdk/official'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import * as schema from './schema'

/** Calendar's tables in Postgres (schema.ts): in mod_calendar, on the module's own connection (ctx.data.db()). */
export type CalendarDb = PostgresJsDatabase<typeof schema>

/** The module's connection as drizzle; call it where the query runs (no connection at import time). */
export function calendarDb(ctx: OfficialModuleContext): CalendarDb {
  return drizzle(ctx.data.db(), { schema })
}
