import { oauthErrorCode, type OAuthDeclarationKept, type OAuthGrant } from 'eigen-sdk/official'
import { CalendarError } from '../errors'

/**
 * What calendar sync asks of the host OAuth service (plan/calendar.md K5/K6, plan/phase-seo-modules.md
 * S5): Google and Microsoft sign-in with the calendar scopes. The host runs authorization code +
 * PKCE, stores and refreshes the tokens; the company's OAuth client per provider is the host's
 * (plan/calendar-oauth-setup.md). Calendar keeps its callback URLs (they are registered at Google
 * and Microsoft): its routes hand the answer to the host's generic flow.
 */

export const SYNC_PROVIDERS = ['google', 'microsoft'] as const
export type SyncProvider = (typeof SYNC_PROVIDERS)[number]

export const PROVIDER_LABEL: Record<SyncProvider, string> = { google: 'Google Calendar', microsoft: 'Microsoft 365 / Outlook' }

/** Calendar's callback URLs from before the host service: kept, so the registered redirect URIs still match. */
export const CALLBACK_PATH: Record<SyncProvider, string> = {
  google: '/api/calendar/oauth/google/callback',
  microsoft: '/api/calendar/oauth/microsoft/callback',
}

/** The calendar scopes (the host adds the identity ones: openid email / offline_access User.Read). */
export const CALENDAR_SCOPES: Record<SyncProvider, readonly string[]> = {
  google: ['https://www.googleapis.com/auth/calendar.events'],
  microsoft: ['Calendars.ReadWrite'],
}

/** The full scope set a pre-host calendar connection was granted (what an imported grant records). */
export const LEGACY_GRANTED_SCOPES: Record<SyncProvider, string[]> = {
  google: ['openid', 'email', 'https://www.googleapis.com/auth/calendar.events'],
  microsoft: ['offline_access', 'User.Read', 'Calendars.ReadWrite'],
}

export function calendarOAuthDeclaration(onConnected: (grant: OAuthGrant) => Promise<void>): OAuthDeclarationKept {
  return {
    providers: {
      google: { scopes: CALENDAR_SCOPES.google, callbackPath: CALLBACK_PATH.google },
      microsoft: { scopes: CALENDAR_SCOPES.microsoft, callbackPath: CALLBACK_PATH.microsoft },
    },
    onConnected,
  }
}

export type Fetch = typeof fetch

export function parseProvider(raw: unknown): SyncProvider {
  if (typeof raw === 'string' && (SYNC_PROVIDERS as readonly string[]).includes(raw)) return raw as SyncProvider
  throw new CalendarError('invalid', 'calendar_err_provider', { allowed: SYNC_PROVIDERS.join(', '), got: JSON.stringify(raw) ?? 'undefined' })
}

/** A host OAuth refusal in calendar's terms (same code and message), so tools and pages map it as before. */
export async function asCalendar<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    const code = oauthErrorCode(err)
    if (code !== null) throw CalendarError.said(code, (err as Error).message, { cause: err })
    throw err
  }
}
