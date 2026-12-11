import type { Locale } from 'eigen-sdk/official'
import { uiLocale } from 'eigen-sdk/official/ui/locale'
import { calendarMessages, type CalendarMessageKey } from './messages'

/**
 * Calendar's strings with the core's call shape (`m.calendar_title()`, `m.calendar_reminder_body({ minutes,
 * time }, { locale })`): in the given language, else the page's UI language (read at every call, so a
 * language switch shows at the next render). The catalog is the module's own (./messages.ts), never
 * the core's. Plain `.ts` (no Svelte kit), so server code, the reminder tick and pages share it.
 */
export type CalendarMessage = (params?: Record<string, string | number>, options?: { locale?: Locale }) => string

export const m = Object.fromEntries(
  calendarMessages.keys.map((key) => [key, ((params, options) => calendarMessages.t(key, options?.locale ?? uiLocale(), params)) as CalendarMessage]),
) as { readonly [K in CalendarMessageKey]: CalendarMessage }
