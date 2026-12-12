import { windowStartFor } from '../accounts/rate-limit.js'
import { hashToken } from '../platform/crypto.js'

export type SubscriptionFetchScope = 'address' | 'subscription' | 'global' | 'invalid'
export type SubscriptionFetchCheck = {
  scope: SubscriptionFetchScope
  subject: string
  override?: number
}

function limitFor(check: SubscriptionFetchCheck): number {
  return check.override ?? (check.scope === 'address' ? 240 : 120)
}

// Build one fixed-window counter statement. RETURNING exposes the new count so
// a blocked increment (count already at the limit) yields no row.
export async function subscriptionFetchStatement(
  db: D1Database, check: SubscriptionFetchCheck, namespace = 'subscription',
): Promise<D1PreparedStatement> {
  const bucket = `${namespace}_${check.scope}`
  const key = check.scope === 'global' ? 'all' : await hashToken(`${bucket}:${check.subject}`)
  const window = windowStartFor(Math.floor(Date.now() / 1000), 60)
  return db.prepare(`INSERT INTO rate_limits (bucket, subject, window_start, count, expires_at)
    VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(bucket, subject, window_start) DO UPDATE SET count = count + 1
      WHERE count < ?
    RETURNING count`).bind(bucket, key, window, window + 60, limitFor(check) + 1)
}

// Interpret one batch result for its check.
export function subscriptionFetchAllowed(result: D1Result, check: SubscriptionFetchCheck): boolean {
  const limit = limitFor(check)
  const row = result.results[0] as { count: number } | undefined
  if (!row || row.count > limit) {
    if (row) console.warn(JSON.stringify({ event: 'subscription_fetch_rate_limited', scope: check.scope, limit }))
    return false
  }
  return true
}

export async function allowSubscriptionFetch(db: D1Database, scope: SubscriptionFetchScope, subject: string, override?: number, namespace = 'subscription') {
  const [allowed] = await allowSubscriptionFetchBatch(db, [{ scope, subject, override }], namespace)
  return allowed
}

// N02: the shared global window is charged only after source admission and
// basic credential validation succeeded, so one scraping source or a flood
// of invalid credentials can no longer drain the quota that valid clients
// rely on. Invalid credentials are billed to their own global window.
export async function chargeGlobalSubscriptionFetch(db: D1Database, override?: number, namespace = 'unified_subscription') {
  const [allowed] = await allowSubscriptionFetchBatch(db, [{ scope: 'global', subject: 'all', override }], namespace)
  return allowed
}

export async function chargeInvalidSubscriptionCredential(db: D1Database, override?: number, namespace = 'unified_subscription') {
  const [allowed] = await allowSubscriptionFetchBatch(db, [{ scope: 'invalid', subject: 'all', override }], namespace)
  return allowed
}

// Evaluate every check in ONE D1 batch: a single round trip and, because the
// statements write, a single serialized write transaction. Public subscription
// fetches used to pay one write round trip per scope; D1 serializes writes per
// database, so those round trips queued behind each other and behind every
// other write (activity events, login throttling), pushing fetch latency into
// client timeout territory.
export async function allowSubscriptionFetchBatch(
  db: D1Database, checks: readonly SubscriptionFetchCheck[], namespace = 'subscription',
): Promise<boolean[]> {
  if (checks.length === 0) return []
  const statements = await Promise.all(checks.map(check => subscriptionFetchStatement(db, check, namespace)))
  const results = await db.batch(statements)
  return results.map((result, index) => subscriptionFetchAllowed(result, checks[index]))
}
