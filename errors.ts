/** Calendar failures with their HTTP meaning (http.ts maps them). */
export class CalendarError extends Error {
  constructor(
    readonly code: 'invalid' | 'not_found' | 'forbidden' | 'upstream' | 'not_configured' | 'unavailable',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'CalendarError'
  }
}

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
}
