import { createHash } from 'node:crypto'
import { decryptEnvelope, encryptEnvelope } from '$lib/server/crypto/envelope'

/**
 * Sealing for calendar OAuth tokens (plan/calendar.md K5/K6): AES-256-GCM (`envelope.ts`) with a
 * key derived for this purpose only from the instance TENANT_MASTER_KEY (like repos' token seal),
 * so the background sync can open it without a person's session. The AAD binds a value to its
 * connection and column: a sealed token can't be moved to another row.
 *
 * Since the host OAuth service (plan/phase-seo-modules.md S5) only opening is used: the tokens
 * calendar sealed before it are moved into host grants (`importLegacyTokens`).
 */

const PURPOSE = 'calendar-oauth-token'

export type TokenSeal = {
  seal(value: string, connectionId: string, column: 'refresh' | 'access'): string
  open(sealed: string, connectionId: string, column: 'refresh' | 'access'): string
}

export function tokenSeal(masterKey: string | undefined): TokenSeal {
  const k = masterKey?.trim()
  if (!k) throw new Error('TENANT_MASTER_KEY is required to store a calendar connection')
  const key = createHash('sha256').update(`${PURPOSE}:${k}`, 'utf8').digest()
  const aad = (id: string, column: string) => `calendar_connections:${id}:${column}`
  return {
    seal: (value, id, column) => encryptEnvelope(value, key, aad(id, column)),
    open: (sealed, id, column) => decryptEnvelope(sealed, key, aad(id, column)),
  }
}
