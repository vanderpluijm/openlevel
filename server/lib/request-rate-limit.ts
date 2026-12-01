import { createHash } from 'node:crypto'
import type { Database } from '../db/database'

export interface DurableRateLimitResult {
  allowed: boolean
  retryAfterSeconds: number
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** Atomic fixed-window limiter shared by every application instance. */
export async function consumeRateLimit(
  db: Database,
  input: { scope: string; subject: string; max: number; windowMs: number; now?: Date },
): Promise<DurableRateLimitResult> {
  const now = input.now ?? new Date()
  const cutoff = new Date(now.getTime() - input.windowMs)
  const rows = await db.query<{ hits: number; window_started_at: string | Date }>(
    `INSERT INTO request_rate_limits (scope, subject_hash, window_started_at, hits)
     VALUES ($1,$2,$3,1)
     ON CONFLICT (scope, subject_hash) DO UPDATE SET
       window_started_at = CASE
         WHEN request_rate_limits.window_started_at <= $4 THEN $3
         ELSE request_rate_limits.window_started_at
       END,
       hits = CASE
         WHEN request_rate_limits.window_started_at <= $4 THEN 1
         ELSE request_rate_limits.hits + 1
       END
     WHERE request_rate_limits.window_started_at <= $4 OR request_rate_limits.hits < $5
     RETURNING hits, window_started_at`,
    [input.scope, digest(input.subject), now.toISOString(), cutoff.toISOString(), input.max],
  )
  const row = rows[0]
  if (row) return { allowed: true, retryAfterSeconds: 0 }
  return { allowed: false, retryAfterSeconds: Math.ceil(input.windowMs / 1000) }
}

/** Forwarded addresses are trusted only when deployment explicitly opts in. */
export function requestSubject(
  header: (name: string) => string | undefined,
  trustProxy: boolean,
): string {
  if (!trustProxy) return 'unverified-client'
  return (
    header('cf-connecting-ip') ??
    header('x-real-ip') ??
    header('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unverified-client'
  )
}
