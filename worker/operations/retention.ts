import type { AppDatabase } from '../db/db.js'

// N08 security fix: one retention policy for records that
// accumulate mailbox/source identifiers in D1.
//
// - email_verifications: rows are kept for 24h past the code's own expiry,
//   which covers both unconsumed and long-consumed codes (a code lives at
//   most CODE_TTL_MS = 10 minutes, so expires_at is always near created_at).
// - rate_limits: rows self-expire at expires_at (unix seconds); the sweep
//   removes every bucket, not a whitelist, so register send-code, recovery
//   and code-attempt buckets are covered too.
// - revoked_sessions: expires_at (migration 0070) carries at least the
//   remaining lifetime of the revoked session; rows are removed once that
//   horizon passes.
//
// Deletes run in bounded batches (1000 rows per statement, at most 10
// statements per call) so a single sweep cannot blow the D1 statement budget.
// The scheduled Worker tracks this sweep as its own task. Deploying the
// schedule requires a free account-level Cron Trigger slot.

export const EMAIL_VERIFICATION_RETENTION_MS = 24 * 60 * 60 * 1_000
const BATCH_LIMIT = 1000
const MAX_BATCHES = 10

async function deleteInBatches(statement: (limit: number) => D1PreparedStatement): Promise<void> {
  for (let batchIndex = 0; batchIndex < MAX_BATCHES; batchIndex += 1) {
    const result = await statement(BATCH_LIMIT).run()
    if (result.meta.changes < BATCH_LIMIT) break
  }
}

export async function cleanRetentionRecords(db: AppDatabase, nowMs: number): Promise<void> {
  const codeCutoffIso = new Date(nowMs - EMAIL_VERIFICATION_RETENTION_MS).toISOString()
  const nowIso = new Date(nowMs).toISOString()
  const rateLimitCutoffSeconds = Math.floor(nowMs / 1_000)

  await deleteInBatches(limit => db.prepare(`DELETE FROM email_verifications WHERE id IN (
    SELECT id FROM email_verifications WHERE expires_at <= ? ORDER BY expires_at, id LIMIT ?
  )`).bind(codeCutoffIso, limit))

  await deleteInBatches(limit => db.prepare(`DELETE FROM rate_limits WHERE rowid IN (
    SELECT rowid FROM rate_limits WHERE expires_at IS NOT NULL AND expires_at <= ? ORDER BY expires_at LIMIT ?
  )`).bind(rateLimitCutoffSeconds, limit))

  await deleteInBatches(limit => db.prepare(`DELETE FROM revoked_sessions WHERE session_id IN (
    SELECT session_id FROM revoked_sessions WHERE expires_at IS NOT NULL AND expires_at <= ? ORDER BY expires_at, session_id LIMIT ?
  )`).bind(nowIso, limit))

  await deleteInBatches(limit => db.prepare(`DELETE FROM admin_sessions WHERE id IN (
    SELECT id FROM admin_sessions WHERE expires_at <= ? ORDER BY expires_at LIMIT ?
  )`).bind(rateLimitCutoffSeconds, limit))

  await deleteInBatches(limit => db.prepare(`DELETE FROM admin_login_history WHERE id IN (
    SELECT id FROM admin_login_history WHERE occurred_at <= ? ORDER BY occurred_at LIMIT ?
  )`).bind(nowMs - 30 * EMAIL_VERIFICATION_RETENTION_MS, limit))
}
