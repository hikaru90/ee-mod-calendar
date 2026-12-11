/**
 * A per-key fixed window in memory (the public booking page's per-visitor limits): at most `limit`
 * takes per `windowMs`, then refused with the seconds until the window ends. Per process, reset on a
 * restart. The same rule as the core's public list sign-up limiter ($lib/server/mail/api-send.ts
 * createMemoryRateLimiter), the module's own copy since it never imports the core.
 */
export type RateLimiter = {
  take(keyId: string): { ok: true } | { ok: false; retryAfterSec: number }
}

export function createMemoryRateLimiter(opts: { limit: number; windowMs: number; now?: () => number }): RateLimiter {
  const now = opts.now ?? Date.now
  const windows = new Map<string, { start: number; count: number }>()
  return {
    take(keyId) {
      const t = now()
      const w = windows.get(keyId)
      if (!w || t - w.start >= opts.windowMs) {
        windows.set(keyId, { start: t, count: 1 })
        return { ok: true }
      }
      if (w.count >= opts.limit) return { ok: false, retryAfterSec: Math.max(1, Math.ceil((w.start + opts.windowMs - t) / 1000)) }
      w.count += 1
      return { ok: true }
    },
  }
}
