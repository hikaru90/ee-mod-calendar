import type { Locale } from 'eigen-sdk/official'
import { calendarErrorMessages, type CalendarErrorKey, type CalendarLabelKey } from './error-messages'

/** A parameter of a refusal: plain data (an id, a number, what was sent), or a word the catalog says (a field's name). */
export type CalendarErrorParam = string | number | { label: CalendarLabelKey }

/**
 * Calendar failures with their HTTP meaning (http.ts maps them). A refusal names its sentence by key
 * (./error-messages.ts); `message` is the English one (logs, specs) and `sentence(locale)` says it
 * in the reader's language at each boundary. `CalendarError.said` carries a sentence another part
 * already said in its reader's language (a Calls refusal, a registry tool's refusal).
 */
export class CalendarError extends Error {
  constructor(
    readonly code: 'invalid' | 'not_found' | 'forbidden' | 'upstream' | 'not_configured' | 'unavailable' | 'revoked',
    readonly key: CalendarErrorKey,
    readonly params?: Record<string, CalendarErrorParam>,
    options?: { cause?: unknown },
  ) {
    super(calendarErrorMessages.t(key, 'en', resolve(params, 'en')), options)
    this.name = 'CalendarError'
  }

  static said(code: CalendarError['code'], sentence: string, options?: { cause?: unknown }): CalendarError {
    return new CalendarError(code, 'calendar_err_said', { sentence }, options)
  }

  sentence(locale: Locale): string {
    return calendarErrorMessages.t(this.key, locale, resolve(this.params, locale))
  }
}

function resolve(params: Record<string, CalendarErrorParam> | undefined, locale: Locale): Record<string, string | number> | undefined {
  if (!params) return undefined
  return Object.fromEntries(
    Object.entries(params).map(([k, v]) => [k, typeof v === 'object' ? calendarErrorMessages.t(v.label, locale) : v]),
  )
}

/** A label param (a field's name the reader reads in their language). */
export const label = (key: CalendarLabelKey): CalendarErrorParam => ({ label: key })

export const ERROR_STATUS: Record<CalendarError['code'], number> = {
  invalid: 400,
  forbidden: 403,
  not_found: 404,
  /** The mail service refused the invitation (K4): nothing was added. */
  upstream: 502,
  /** Calendar sync's OAuth app settings are missing (K5/K6): the message names them. */
  not_configured: 503,
  /** The host OAuth service could not finish a sign-in because the module is switched off (S5). */
  unavailable: 503,
  /** The provider withdrew the calendar grant (core-api 1.13.0): connecting again fixes it, like the host's 409. */
  revoked: 409,
}
