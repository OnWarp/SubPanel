import { queryFirst, type AppDatabase } from '../db/db.js'
import { apiError } from '../platform/api-error.js'

// Fixed-window counters on the shared rate_limits table (docs/d1/SCHEMA.md:
// bucket is reusable across features). A missing table is treated as "no
// limit recorded", mirroring isModuleReady's tolerance for unprepared D1 —
// except for callers that pass `strict`, where a missing table is a
// monitorable temporary failure instead of a silent fail-open (security fix
// F10: the limiter must never silently disappear in D1 mode).

function missingTable(error: unknown): boolean {
  return error instanceof Error && /no such table/i.test(error.message)
}

// Statement that atomically reserves one hit: the insert path always fits
// (limit >= 1), the conflict path only increments while count < limit, so
// the check-and-increment is a single atomic statement with no read/write race.
export function reserveWindowHitStatement(
  db: AppDatabase,
  bucket: string,
  subject: string,
  windowStart: number,
  expiresAt: number,
  limit: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO rate_limits (bucket, subject, window_start, count, expires_at)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(bucket, subject, window_start) DO UPDATE SET
         count = count + 1,
         expires_at = excluded.expires_at
       WHERE rate_limits.count < ?`,
    )
    .bind(bucket, subject, windowStart, expiresAt, limit)
}

// Runs the reservation statement; returns true when the hit was reserved
// (meta.changes >= 1), false when the window is already exhausted.
export async function reserveWindowHit(
  db: AppDatabase,
  bucket: string,
  subject: string,
  windowStart: number,
  expiresAt: number,
  limit: number,
  options?: { strict?: boolean },
): Promise<boolean> {
  try {
    const result = await reserveWindowHitStatement(db, bucket, subject, windowStart, expiresAt, limit).run()
    return result.meta.changes >= 1
  } catch (error) {
    if (missingTable(error)) {
      if (options?.strict) {
        console.warn(JSON.stringify({ event: 'security.rate_limit_unavailable', bucket }))
        throw apiError(503, 'RATE_LIMIT_UNAVAILABLE', '安全限流暂不可用，请稍后再试')
      }
      return true
    }
    throw error
  }
}

export const windowStartFor = (nowSeconds: number, windowSeconds: number): number =>
  Math.floor(nowSeconds / windowSeconds) * windowSeconds

export async function countWindowHits(
  db: AppDatabase,
  bucket: string,
  subject: string,
  windowStart: number,
): Promise<number> {
  try {
    const row = await queryFirst<{ count: number }>(
      db
        .prepare('SELECT count FROM rate_limits WHERE bucket = ? AND subject = ? AND window_start = ?')
        .bind(bucket, subject, windowStart),
    )
    return row?.count ?? 0
  } catch (error) {
    if (missingTable(error)) return 0
    throw error
  }
}

export async function recordWindowHit(
  db: AppDatabase,
  bucket: string,
  subject: string,
  windowStart: number,
  expiresAt: number,
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO rate_limits (bucket, subject, window_start, count, expires_at)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(bucket, subject, window_start) DO UPDATE SET count = count + 1`,
      )
      .bind(bucket, subject, windowStart, expiresAt)
      .run()
  } catch (error) {
    if (missingTable(error)) return
    throw error
  }
}

export async function clearWindowHits(db: AppDatabase, bucket: string, subject: string): Promise<void> {
  try {
    await db.prepare('DELETE FROM rate_limits WHERE bucket = ? AND subject = ?').bind(bucket, subject).run()
  } catch (error) {
    if (missingTable(error)) return
    throw error
  }
}

// Refunds one reserved hit (used when an attempt that was atomically
// reserved turns out to be a success, preserving failure-only accounting).
export async function refundWindowHit(
  db: AppDatabase,
  bucket: string,
  subject: string,
  windowStart: number,
): Promise<void> {
  try {
    await db
      .prepare('UPDATE rate_limits SET count = count - 1 WHERE bucket = ? AND subject = ? AND window_start = ? AND count > 0')
      .bind(bucket, subject, windowStart)
      .run()
  } catch (error) {
    if (missingTable(error)) return
    throw error
  }
}

// Login throttling. Failed attempts count against the source address and
// against the (account, source) pair. Security fix N03: the pair bucket
// replaces the old per-account hard lock that any anonymous source could
// trigger, so a leaked identifier no longer locks the victim out from every
// address; a single source still gets at most LOGIN_ACCOUNT_SOURCE_LIMIT
// guesses per account per window, and the per-source cap across all accounts
// is unchanged, so the overall brute-force strength does not drop.
export const LOGIN_ACCOUNT_LIMIT = { bucket: 'login_account', limit: 10, windowSeconds: 15 * 60 } as const
export const LOGIN_SOURCE_LIMIT = { bucket: 'login_source', limit: 30, windowSeconds: 15 * 60 } as const
export const LOGIN_ACCOUNT_SOURCE_LIMIT = { bucket: 'login_account_source', limit: 10, windowSeconds: 15 * 60 } as const

// Best-effort fixed-window limiter on KV (security fix F10): D1 mode keeps
// the atomic SQL reservations above; the legacy KV account store has no
// transactional counter, so this is a read-modify-write window keyed under
// `rl:` with a TTL. It is not atomic across concurrent requests, but it does
// stop the previously unlimited KV-mode login spraying. Keys expire with the
// window via expirationTtl.
const KV_RL_PREFIX = 'rl:login:v1:'

export async function reserveKvWindowHit(
  kv: KVNamespace,
  bucket: string,
  subject: string,
  nowSeconds: number,
  windowSeconds: number,
  limit: number,
): Promise<boolean> {
  const windowStart = windowStartFor(nowSeconds, windowSeconds)
  const key = `${KV_RL_PREFIX}${bucket}:${subject}`
  const raw = await kv.get(key)
  let count = 0
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw) as { start?: unknown; count?: unknown }
      if (parsed.start === windowStart && typeof parsed.count === 'number') count = parsed.count
    } catch {
      count = 0
    }
  }
  if (count >= limit) return false
  await kv.put(key, JSON.stringify({ start: windowStart, count: count + 1 }), { expirationTtl: windowSeconds })
  return true
}

export async function refundKvWindowHit(
  kv: KVNamespace,
  bucket: string,
  subject: string,
  nowSeconds: number,
  windowSeconds: number,
): Promise<void> {
  const windowStart = windowStartFor(nowSeconds, windowSeconds)
  const key = `${KV_RL_PREFIX}${bucket}:${subject}`
  const raw = await kv.get(key)
  if (raw === null) return
  try {
    const parsed = JSON.parse(raw) as { start?: unknown; count?: unknown }
    if (parsed.start === windowStart && typeof parsed.count === 'number' && parsed.count > 0) {
      await kv.put(key, JSON.stringify({ start: windowStart, count: parsed.count - 1 }), { expirationTtl: windowSeconds })
    }
  } catch {
    // Corrupt counter: drop it so the next attempt starts a clean window.
    await kv.delete(key)
  }
}

export async function loginRateLimited(
  db: AppDatabase,
  identifierKey: string,
  sourceKey: string,
  nowSeconds: number,
): Promise<boolean> {
  const accountHits = await countWindowHits(
    db,
    LOGIN_ACCOUNT_LIMIT.bucket,
    identifierKey,
    windowStartFor(nowSeconds, LOGIN_ACCOUNT_LIMIT.windowSeconds),
  )
  if (accountHits >= LOGIN_ACCOUNT_LIMIT.limit) return true
  const sourceHits = await countWindowHits(
    db,
    LOGIN_SOURCE_LIMIT.bucket,
    sourceKey,
    windowStartFor(nowSeconds, LOGIN_SOURCE_LIMIT.windowSeconds),
  )
  return sourceHits >= LOGIN_SOURCE_LIMIT.limit
}

export async function recordLoginFailure(
  db: AppDatabase,
  identifierKey: string,
  sourceKey: string,
  nowSeconds: number,
): Promise<void> {
  for (const rule of [LOGIN_ACCOUNT_LIMIT, LOGIN_SOURCE_LIMIT]) {
    const windowStart = windowStartFor(nowSeconds, rule.windowSeconds)
    const subject = rule === LOGIN_ACCOUNT_LIMIT ? identifierKey : sourceKey
    await recordWindowHit(db, rule.bucket, subject, windowStart, windowStart + rule.windowSeconds)
  }
}

export async function clearLoginFailures(db: AppDatabase, identifierKey: string): Promise<void> {
  await clearWindowHits(db, LOGIN_ACCOUNT_LIMIT.bucket, identifierKey)
}
