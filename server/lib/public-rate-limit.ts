import type { Context } from 'hono'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { consumeRateLimit, requestSubject } from './request-rate-limit'

const WINDOW_MS = 60_000

/** Protect both the tenant resource and, when a trusted proxy exists, one client. */
export async function allowPublicWrite(
  c: Context<AppEnv>,
  db: Database,
  scope: string,
  locationId: string,
  trustProxy = false,
): Promise<boolean> {
  const resource = await consumeRateLimit(db, {
    scope: `public:${scope}:resource`,
    subject: locationId,
    max: 120,
    windowMs: WINDOW_MS,
  })
  if (!resource.allowed) {
    c.header('Retry-After', String(resource.retryAfterSeconds))
    return false
  }
  if (!trustProxy) return true
  const client = await consumeRateLimit(db, {
    scope: `public:${scope}:client`,
    subject: `${locationId}:${requestSubject((name) => c.req.header(name), true)}`,
    max: 20,
    windowMs: WINDOW_MS,
  })
  if (!client.allowed) c.header('Retry-After', String(client.retryAfterSeconds))
  return client.allowed
}
