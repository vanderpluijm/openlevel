import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { deleteCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import type { AppEnv } from '../app-env'
import type { Database } from '../db/database'
import { verifyPassword } from '../lib/password'
import { consumeRateLimit, requestSubject } from '../lib/request-rate-limit'
import { SESSION_TTL_SECONDS, createSession } from '../lib/session'
import { SESSION_COOKIE, operatorAuth } from '../middleware/auth'
import { type Operator, OperatorsRepo } from '../repos/operators-repo'

/** Login throttle: at most 10 attempts per IP per minute. Argon2id already
 *  makes each guess expensive; this caps an online brute-force spray. */
const LOGIN_MAX_ATTEMPTS = 10
const LOGIN_WINDOW_MS = 60_000

export interface AuthDeps {
  db: Database
  sessionSecret: string
  /** Set Secure on the session cookie (true in production over HTTPS). */
  secure?: boolean
  /** Injectable clock for deterministic rate-limit tests. */
  now?: () => number
  /** Override the login throttle (tests pin small limits). */
  loginRateLimit?: { max: number; windowMs: number }
  trustProxy?: boolean
}

const loginSchema = z.object({ email: z.string().min(1), password: z.string().min(1) })

function publicOperator(o: Operator) {
  return { id: o.id, email: o.email, name: o.name, role: o.role }
}

export function authRoute(deps: AuthDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>()
  const operators = new OperatorsRepo(deps.db)
  const clock = () => deps.now?.() ?? Date.now()

  app.post('/login', zValidator('json', loginSchema), async (c) => {
    const { email, password } = c.req.valid('json')
    const limit = deps.loginRateLimit ?? { max: LOGIN_MAX_ATTEMPTS, windowMs: LOGIN_WINDOW_MS }
    const account = await consumeRateLimit(deps.db, {
      scope: 'auth:login:account',
      subject: email.trim().toLowerCase(),
      max: limit.max,
      windowMs: limit.windowMs,
      now: new Date(clock()),
    })
    const client = deps.trustProxy
      ? await consumeRateLimit(deps.db, {
          scope: 'auth:login:client',
          subject: requestSubject((name) => c.req.header(name), true),
          max: limit.max * 5,
          windowMs: limit.windowMs,
          now: new Date(clock()),
        })
      : { allowed: true, retryAfterSeconds: 0 }
    if (!account.allowed || !client.allowed) {
      c.header('Retry-After', String(Math.max(account.retryAfterSeconds, client.retryAfterSeconds)))
      return c.json({ error: 'too many attempts' }, 429)
    }
    const operator = await operators.findByEmail(email)
    // Always run verify against a found hash; a generic 401 avoids leaking which
    // half failed (user-enumeration). verifyPassword returns false, never throws.
    if (!operator || !(await verifyPassword(operator.password_hash, password))) {
      return c.json({ error: 'invalid credentials' }, 401)
    }
    const token = createSession({ operatorId: operator.id }, deps.sessionSecret)
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      secure: deps.secure ?? false,
      maxAge: SESSION_TTL_SECONDS,
    })
    return c.json({ ok: true, operator: publicOperator(operator), token })
  })

  app.post('/logout', (c) => {
    deleteCookie(c, SESSION_COOKIE, { path: '/' })
    return c.json({ ok: true })
  })

  app.get('/me', operatorAuth(deps.sessionSecret), async (c) => {
    const operator = await operators.getById(c.get('operatorId'))
    if (!operator) return c.json({ error: 'not found' }, 404)
    return c.json({ operator: publicOperator(operator) })
  })

  return app
}
