import type { AttendeeRow, CalendarStore, EventRow } from './store'
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm'
import { calendarAttendees, calendarEvents, calendarPasses, calendarPreferences, calendarCompanySettings, calendarRemindersSent } from './schema'
import type { CalendarDb } from './db'

/** CalendarStore over Postgres (migration 0138; in mod_calendar, on the module's own connection). */

type Selected = typeof calendarEvents.$inferSelect

/** postgres-js hands timestamptz[] back as strings in some paths: normalise to Dates (fail loud on garbage). */
function toDates(id: string, values: unknown): Date[] {
  if (!Array.isArray(values)) throw new Error(`calendar event ${id} has malformed exdates`)
  return values.map((v) => {
    const d = v instanceof Date ? v : new Date(String(v))
    if (Number.isNaN(d.getTime())) throw new Error(`calendar event ${id} has a malformed exdate ${JSON.stringify(v)}`)
    return d
  })
}

const toRow = (r: Selected): EventRow => ({ ...r, exdates: toDates(r.id, r.exdates) })

/** Events (by id) where one of the members is a member guest. */
const guestOf = (memberIds: readonly string[]) =>
  sql`select ${calendarAttendees.eventId} from ${calendarAttendees} where ${inArray(calendarAttendees.memberId, [...memberIds])}`

export function dbCalendarStore(db: CalendarDb): CalendarStore {
  return {
    async insertEvent(row, attendees) {
      await db.transaction(async (tx) => {
        await tx.insert(calendarEvents).values(row)
        if (attendees.length > 0) await tx.insert(calendarAttendees).values(attendees)
      })
    },
    async getEvent(id) {
      const [r] = await db.select().from(calendarEvents).where(eq(calendarEvents.id, id)).limit(1)
      return r ? toRow(r) : null
    },
    async updateEvent(id, patch) {
      const out = await db.update(calendarEvents).set(patch).where(eq(calendarEvents.id, id)).returning({ id: calendarEvents.id })
      if (out.length === 0) throw new Error(`calendar event ${id} not found`)
    },
    async deleteEvent(id) {
      await db.delete(calendarEvents).where(eq(calendarEvents.id, id))
    },
    async replaceAttendees(eventId, rows) {
      await db.transaction(async (tx) => {
        await tx.delete(calendarAttendees).where(eq(calendarAttendees.eventId, eventId))
        if (rows.length > 0) await tx.insert(calendarAttendees).values(rows)
      })
    },
    async attendees(eventIds) {
      if (eventIds.length === 0) return []
      return (await db
        .select()
        .from(calendarAttendees)
        .where(inArray(calendarAttendees.eventId, [...eventIds]))
        .orderBy(asc(calendarAttendees.createdAt), asc(calendarAttendees.id))) as AttendeeRow[]
    },
    async overrides(seriesId) {
      const rows = await db.select().from(calendarEvents).where(eq(calendarEvents.recurrenceId, seriesId)).orderBy(asc(calendarEvents.originalStart))
      return rows.map(toRow)
    },
    async scanEvents(ownerId, afterId, limit) {
      const rows = await db
        .select()
        .from(calendarEvents)
        .where(
          and(
            isNull(calendarEvents.recurrenceId),
            ownerId === null ? undefined : eq(calendarEvents.ownerId, ownerId),
            afterId === null ? undefined : gt(calendarEvents.id, afterId),
          ),
        )
        .orderBy(asc(calendarEvents.id))
        .limit(limit)
      return rows.map(toRow)
    },
    async scanSeries(endingAfter, afterId, limit) {
      const rows = await db
        .select()
        .from(calendarEvents)
        .where(
          and(
            isNull(calendarEvents.recurrenceId),
            isNotNull(calendarEvents.rrule),
            or(isNull(calendarEvents.recurrenceEndsAt), gt(calendarEvents.recurrenceEndsAt, endingAfter)),
            afterId === null ? undefined : gt(calendarEvents.id, afterId),
          ),
        )
        .orderBy(asc(calendarEvents.id))
        .limit(limit)
      return rows.map(toRow)
    },
    async claimPass(name, at, every) {
      // One statement: the row is made, or taken over when its last run is old enough; a concurrent
      // claim waits on the row lock and then finds it recent.
      const claimed = await db
        .insert(calendarPasses)
        .values({ name, ranAt: at })
        .onConflictDoUpdate({
          target: calendarPasses.name,
          set: { ranAt: at },
          setWhere: lte(calendarPasses.ranAt, new Date(at.getTime() - every)),
        })
        .returning({ name: calendarPasses.name })
      return claimed.length > 0
    },
    async inRange(memberIds, from, to) {
      if (memberIds.length === 0) return []
      const ids = [...memberIds]
      const mine = (key: typeof calendarEvents.id | typeof calendarEvents.recurrenceId) =>
        or(inArray(calendarEvents.ownerId, ids), sql`${key} in (${guestOf(ids)})`)
      const overlaps = and(lt(calendarEvents.startsAt, to), gt(calendarEvents.endsAt, from))
      const tops = await db
        .select()
        .from(calendarEvents)
        .where(
          and(
            isNull(calendarEvents.recurrenceId),
            mine(calendarEvents.id),
            or(
              and(isNull(calendarEvents.rrule), overlaps),
              and(
                isNotNull(calendarEvents.rrule),
                lt(calendarEvents.startsAt, to),
                or(isNull(calendarEvents.recurrenceEndsAt), gt(calendarEvents.recurrenceEndsAt, from)),
              ),
            ),
          ),
        )
      const seriesIds = tops.filter((r) => r.rrule !== null).map((r) => r.id)
      const changed = await db
        .select()
        .from(calendarEvents)
        .where(
          and(
            isNotNull(calendarEvents.recurrenceId),
            or(
              and(mine(calendarEvents.recurrenceId), overlaps),
              seriesIds.length > 0 ? inArray(calendarEvents.recurrenceId, seriesIds) : sql`false`,
            ),
          ),
        )
      return [...tops, ...changed]
        .map(toRow)
        .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.id.localeCompare(b.id))
    },
    async defaultVisibility(memberId) {
      const [r] = await db
        .select({ v: calendarPreferences.defaultVisibility })
        .from(calendarPreferences)
        .where(eq(calendarPreferences.memberId, memberId))
        .limit(1)
      return r?.v ?? null
    },
    async setDefaultVisibility(memberId, visibility, at) {
      await db
        .insert(calendarPreferences)
        .values({ memberId, defaultVisibility: visibility, updatedAt: at })
        .onConflictDoUpdate({ target: calendarPreferences.memberId, set: { defaultVisibility: visibility, updatedAt: at } })
    },
    async weekNumbers(memberId) {
      const [r] = await db
        .select({ on: calendarPreferences.showWeekNumbers })
        .from(calendarPreferences)
        .where(eq(calendarPreferences.memberId, memberId))
        .limit(1)
      return r?.on ?? null
    },
    async setWeekNumbers(memberId, on, at) {
      await db
        .insert(calendarPreferences)
        .values({ memberId, showWeekNumbers: on, updatedAt: at })
        .onConflictDoUpdate({ target: calendarPreferences.memberId, set: { showWeekNumbers: on, updatedAt: at } })
    },
    async fullWeek(memberId) {
      const [r] = await db
        .select({ on: calendarPreferences.fullWeek })
        .from(calendarPreferences)
        .where(eq(calendarPreferences.memberId, memberId))
        .limit(1)
      return r?.on ?? null
    },
    async setFullWeek(memberId, on, at) {
      await db
        .insert(calendarPreferences)
        .values({ memberId, fullWeek: on, updatedAt: at })
        .onConflictDoUpdate({ target: calendarPreferences.memberId, set: { fullWeek: on, updatedAt: at } })
    },
    async showColleagues(memberId) {
      const [r] = await db
        .select({ on: calendarPreferences.showColleagues })
        .from(calendarPreferences)
        .where(eq(calendarPreferences.memberId, memberId))
        .limit(1)
      return r?.on ?? null
    },
    async setShowColleagues(memberId, on, at) {
      await db
        .insert(calendarPreferences)
        .values({ memberId, showColleagues: on, updatedAt: at })
        .onConflictDoUpdate({ target: calendarPreferences.memberId, set: { showColleagues: on, updatedAt: at } })
    },
    async workDays() {
      const [r] = await db.select({ days: calendarCompanySettings.workDays }).from(calendarCompanySettings).limit(1)
      return r?.days ?? null
    },
    async setWorkDays(days, by, at) {
      const set = { workDays: [...days], updatedBy: by, updatedAt: at }
      await db.insert(calendarCompanySettings).values(set).onConflictDoUpdate({ target: calendarCompanySettings.id, set })
    },
    async reminderMinutes(memberIds) {
      if (memberIds.length === 0) return new Map()
      const rows = await db
        .select({ memberId: calendarPreferences.memberId, minutes: calendarPreferences.reminderMinutes })
        .from(calendarPreferences)
        .where(inArray(calendarPreferences.memberId, [...memberIds]))
      return new Map(rows.map((r) => [r.memberId, r.minutes]))
    },
    async setReminderMinutes(memberId, minutes, at) {
      await db
        .insert(calendarPreferences)
        .values({ memberId, reminderMinutes: minutes, updatedAt: at })
        .onConflictDoUpdate({ target: calendarPreferences.memberId, set: { reminderMinutes: minutes, updatedAt: at } })
    },
    async claimReminder(key, at) {
      const rows = await db
        .insert(calendarRemindersSent)
        .values({ eventId: key.eventId, occurrenceStart: key.occurrenceStart, memberId: key.memberId, sentAt: at })
        .onConflictDoNothing()
        .returning({ eventId: calendarRemindersSent.eventId })
      return rows.length === 1
    },
    async releaseReminder(key) {
      await db
        .delete(calendarRemindersSent)
        .where(
          and(
            eq(calendarRemindersSent.eventId, key.eventId),
            eq(calendarRemindersSent.occurrenceStart, key.occurrenceStart),
            eq(calendarRemindersSent.memberId, key.memberId),
          ),
        )
    },
    async pruneReminders(before) {
      const rows = await db
        .delete(calendarRemindersSent)
        .where(lt(calendarRemindersSent.occurrenceStart, before))
        .returning({ eventId: calendarRemindersSent.eventId })
      return rows.length
    },
  }
}

/**
 * lifecycle.memberRemoved (official.ts): a removed member's attendee rows on events keep their place but
 * read as `label` ("Former member") with no address (wish f3bd0f54, GDPR), as the core's scrub did
 * (drizzle/0221_former_member_gdpr.sql). Idempotent.
 */
export async function forgetCalendarMember(db: CalendarDb, memberId: string, label: string): Promise<void> {
  await db.update(calendarAttendees).set({ name: label, email: null }).where(eq(calendarAttendees.memberId, memberId))
}
