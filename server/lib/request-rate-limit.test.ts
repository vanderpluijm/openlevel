import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { PgliteDatabase } from '../db/pglite-database'
import { consumeRateLimit } from './request-rate-limit'

const SCHEMA = readFileSync(fileURLToPath(new URL('../../db/schema.sql', import.meta.url)), 'utf8')

test('durable limiter atomically blocks at the cap and resets after the window', async () => {
  const pg = new PGlite()
  await pg.exec(SCHEMA)
  const db = new PgliteDatabase(pg)
  const at = new Date('2026-01-01T00:00:00.000Z')
  const hit = (now: Date) => consumeRateLimit(db, { scope: 'test', subject: 'same', max: 2, windowMs: 60_000, now })

  expect((await hit(at)).allowed).toBe(true)
  expect((await hit(new Date(at.getTime() + 1))).allowed).toBe(true)
  expect((await hit(new Date(at.getTime() + 2))).allowed).toBe(false)
  expect((await hit(new Date(at.getTime() + 60_001))).allowed).toBe(true)
})
