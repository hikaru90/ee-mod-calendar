import { createHash, randomBytes } from 'node:crypto'
import { CalendarError } from '../errors'

/**
 * OAuth for calendar sync (plan/calendar.md K5/K6, plan/calendar-oauth-setup.md): authorization
 * code + PKCE (S256) against Google and Microsoft identity, with the company's own OAuth apps.
 * The client id/secret come from the os workload's env (`ee secret set os …`); a provider whose
 * settings are missing refuses loud ("not configured", naming the settings), never silently.
 */

export const SYNC_PROVIDERS = ['google', 'microsoft'] as const
export type SyncProvider = (typeof SYNC_PROVIDERS)[number]

export const PROVIDER_LABEL: Record<SyncProvider, string> = { google: 'Google Calendar', microsoft: 'Microsoft 365 / Outlook' }

/** The settings each provider needs (names of ee secrets / env vars). */
export const PROVIDER_SETTINGS: Record<SyncProvider, readonly string[]> = {
  google: ['GOOGLE_CALENDAR_CLIENT_ID', 'GOOGLE_CALENDAR_CLIENT_SECRET'],
  microsoft: ['MICROSOFT_CALENDAR_CLIENT_ID', 'MICROSOFT_CALENDAR_CLIENT_SECRET', 'MICROSOFT_CALENDAR_TENANT'],
}

export const CALLBACK_PATH: Record<SyncProvider, string> = {
  google: '/api/calendar/oauth/google/callback',
  microsoft: '/api/calendar/oauth/microsoft/callback',
}

export type OAuthConfig = {
  provider: SyncProvider
  clientId: string
  clientSecret: string
  authorizeUrl: string
  tokenUrl: string
  scopes: string[]
  redirectUri: string
}

export type Fetch = typeof fetch

export function parseProvider(raw: unknown): SyncProvider {
  if (typeof raw === 'string' && (SYNC_PROVIDERS as readonly string[]).includes(raw)) return raw as SyncProvider
  throw new CalendarError('invalid', `provider must be one of ${SYNC_PROVIDERS.join(', ')}, got ${JSON.stringify(raw)}`)
}

/** The provider's OAuth app from the env; throws CalendarError('not_configured') naming what is missing. */
export function oauthConfig(provider: SyncProvider, env: Record<string, string | undefined>, origin: string): OAuthConfig {
  const missing = PROVIDER_SETTINGS[provider].filter((k) => !env[k]?.trim())
  if (missing.length > 0) {
    throw new CalendarError(
      'not_configured',
      `${PROVIDER_LABEL[provider]} sync is not configured: set ${missing.join(', ')} (ee secret set os <NAME>, see plan/calendar-oauth-setup.md).`,
    )
  }
  if (!origin.trim()) throw new Error('calendar sync: the console origin (ORIGIN) is not set, so there is no OAuth redirect URL')
  const redirectUri = new URL(CALLBACK_PATH[provider], origin).href
  const v = (k: string) => env[k]!.trim()
  if (provider === 'google') {
    return {
      provider,
      clientId: v('GOOGLE_CALENDAR_CLIENT_ID'),
      clientSecret: v('GOOGLE_CALENDAR_CLIENT_SECRET'),
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      scopes: ['openid', 'email', 'https://www.googleapis.com/auth/calendar.events'],
      redirectUri,
    }
  }
  const tenant = encodeURIComponent(v('MICROSOFT_CALENDAR_TENANT'))
  return {
    provider,
    clientId: v('MICROSOFT_CALENDAR_CLIENT_ID'),
    clientSecret: v('MICROSOFT_CALENDAR_CLIENT_SECRET'),
    authorizeUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
    tokenUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    scopes: ['offline_access', 'User.Read', 'Calendars.ReadWrite'],
    redirectUri,
  }
}

export function newPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: pkceChallenge(verifier) }
}

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

export function newState(): string {
  return randomBytes(24).toString('base64url')
}

export function authorizationUrl(cfg: OAuthConfig, state: string, challenge: string): string {
  const u = new URL(cfg.authorizeUrl)
  u.searchParams.set('client_id', cfg.clientId)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('redirect_uri', cfg.redirectUri)
  u.searchParams.set('scope', cfg.scopes.join(' '))
  u.searchParams.set('state', state)
  u.searchParams.set('code_challenge', challenge)
  u.searchParams.set('code_challenge_method', 'S256')
  if (cfg.provider === 'google') {
    // A refresh token every time (offline + consent), so a reconnect never ends up without one.
    u.searchParams.set('access_type', 'offline')
    u.searchParams.set('prompt', 'consent')
  } else {
    u.searchParams.set('response_mode', 'query')
  }
  return u.href
}

export type TokenSet = { accessToken: string; refreshToken: string | null; expiresAt: Date; idToken: string | null }

async function tokenRequest(cfg: OAuthConfig, body: Record<string, string>, f: Fetch, now: Date, what: string): Promise<TokenSet> {
  const res = await f(cfg.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...body }).toString(),
  })
  const text = await res.text()
  let data: Record<string, unknown>
  try {
    data = JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new CalendarError('upstream', `${PROVIDER_LABEL[cfg.provider]} ${what} answered ${res.status} with no JSON`)
  }
  if (!res.ok || typeof data.access_token !== 'string') {
    // The error code and description only: never the request (it carries the secret and the code).
    const code = typeof data.error === 'string' ? data.error : `HTTP ${res.status}`
    const desc = typeof data.error_description === 'string' ? `: ${data.error_description.slice(0, 200)}` : ''
    throw new CalendarError('upstream', `${PROVIDER_LABEL[cfg.provider]} ${what} failed (${code}${desc})`)
  }
  const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : Number(data.expires_in)
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) throw new CalendarError('upstream', `${PROVIDER_LABEL[cfg.provider]} ${what}: no expires_in`)
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : null,
    expiresAt: new Date(now.getTime() + expiresIn * 1000),
    idToken: typeof data.id_token === 'string' ? data.id_token : null,
  }
}

/** The callback's code → tokens (PKCE verifier included). A connect without a refresh token fails loud. */
export async function exchangeCode(cfg: OAuthConfig, code: string, verifier: string, f: Fetch, now: Date): Promise<TokenSet & { refreshToken: string }> {
  const t = await tokenRequest(
    cfg,
    { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: cfg.redirectUri, scope: cfg.scopes.join(' ') },
    f,
    now,
    'sign-in',
  )
  if (!t.refreshToken) throw new CalendarError('upstream', `${PROVIDER_LABEL[cfg.provider]} gave no refresh token: connect again and allow offline access`)
  return { ...t, refreshToken: t.refreshToken }
}

/** A fresh access token; the provider may rotate the refresh token (Microsoft does). */
export async function refreshAccess(cfg: OAuthConfig, refreshToken: string, f: Fetch, now: Date): Promise<TokenSet> {
  return tokenRequest(cfg, { grant_type: 'refresh_token', refresh_token: refreshToken, scope: cfg.scopes.join(' ') }, f, now, 'token refresh')
}

/** The `email` claim of an id token straight from the token endpoint (TLS, our own client: no signature check needed for a label). */
export function emailFromIdToken(idToken: string | null): string | null {
  if (!idToken) return null
  const part = idToken.split('.')[1]
  if (!part) return null
  try {
    const claims = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { email?: unknown }
    return typeof claims.email === 'string' ? claims.email : null
  } catch {
    return null
  }
}
