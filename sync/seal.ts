import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

/**
 * Sealing for calendar OAuth tokens (plan/calendar.md K5/K6): AES-256-GCM with a key derived for
 * this purpose only from the instance TENANT_MASTER_KEY (like repos' token seal), so the background
 * sync can open it without a person's session. The AAD binds a value to its connection and column:
 * a sealed token can't be moved to another row.
 *
 * Since the host OAuth service (plan/phase-seo-modules.md S5) only opening is used: the tokens
 * calendar sealed before it are moved into host grants (`importLegacyTokens`). Live, the key comes
 * from the host (`keysOf(ctx).legacyKey(TOKEN_KEY_PURPOSE)`, sync/live.ts: the same derivation as
 * tokenSealKey; the module never sees the master key). The envelope is the core's format
 * (`{"v":1,"iv","tag","data"}`, base64) byte for byte, so every token sealed before still opens.
 */

/** The key purpose (the host derives sha256(`calendar-oauth-token:<master key>`)). */
export const TOKEN_KEY_PURPOSE = 'calendar-oauth-token'

export type TokenSeal = {
  seal(value: string, connectionId: string, column: 'refresh' | 'access'): string
  open(sealed: string, connectionId: string, column: 'refresh' | 'access'): string
}

/** The same derivation from a given master key (tests; the live key comes from the host). */
export function tokenSealKey(masterKey: string | undefined): Uint8Array {
  const k = masterKey?.trim()
  if (!k) throw new Error('TENANT_MASTER_KEY is required to store a calendar connection')
  return createHash('sha256').update(`${TOKEN_KEY_PURPOSE}:${k}`, 'utf8').digest()
}

const ALGO = 'aes-256-gcm'
const IV_BYTES = 12
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

function seal(plaintext: string, key: Uint8Array, aad: string): string {
  if (key.length !== 32) throw new Error('Envelope key must be 32 bytes')
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGO, key, iv)
  cipher.setAAD(Buffer.from(aad, 'utf8'))
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return JSON.stringify({ v: 1, iv: b64(iv), tag: b64(cipher.getAuthTag()), data: b64(encrypted) })
}

function open(sealed: string, key: Uint8Array, aad: string): string {
  if (key.length !== 32) throw new Error('Envelope key must be 32 bytes')
  const parsed = JSON.parse(sealed) as { v?: unknown; iv?: unknown; tag?: unknown; data?: unknown }
  // `data` may be "" (empty plaintext); only iv/tag must be non-empty.
  if (parsed.v !== 1 || typeof parsed.iv !== 'string' || !parsed.iv || typeof parsed.tag !== 'string' || !parsed.tag || typeof parsed.data !== 'string')
    throw new Error('Invalid encrypted envelope payload')
  const decipher = createDecipheriv(ALGO, key, Buffer.from(parsed.iv, 'base64'))
  decipher.setAAD(Buffer.from(aad, 'utf8'))
  decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(parsed.data, 'base64')), decipher.final()]).toString('utf8')
}

export function tokenSeal(key: Uint8Array): TokenSeal {
  const aad = (id: string, column: string) => `calendar_connections:${id}:${column}`
  return {
    seal: (value, id, column) => seal(value, key, aad(id, column)),
    open: (sealed, id, column) => open(sealed, key, aad(id, column)),
  }
}
