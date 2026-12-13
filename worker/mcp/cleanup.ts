import { completeMcpPurgeCleanup } from '../accounts/purge-cleanup.js'

// F08: expired, unclaimed sensitive-delivery payloads are wiped on the cron
// sweep so an old D1 read/backup cannot expose unclaimed codes, and any
// leftover legacy plaintext payload (not an AES-GCM envelope) is wiped on
// every sweep regardless of expiry, matching migration 0069. Claimed rows
// already carry payload='null'; existing unclaimed batches are never voided.
async function purgeExpiredDeliveryPayloads(db: D1Database, now: number): Promise<void> {
  try {
    await db.prepare(`UPDATE mcp_sensitive_deliveries SET payload='null'
      WHERE expires_at <= ? AND consumed_at IS NULL AND payload <> 'null'`).bind(now).run()
    await db.prepare(`UPDATE mcp_sensitive_deliveries SET payload='null'
      WHERE consumed_at IS NULL AND payload <> 'null'
        AND json_extract(payload, '$.encrypted') IS NULL`).run()
  } catch (error) {
    if (error instanceof Error && /no such table/i.test(error.message)) return
    throw error
  }
}

export async function runMcpCleanup(env: Env) {
  const { DB: db } = env
  const now = Date.now()
  await purgeExpiredDeliveryPayloads(db, now)
  const job = await db.prepare(`UPDATE mcp_cleanup_jobs SET state='running', attempts=attempts+1, lease_expires_at=?
    WHERE id=(SELECT id FROM mcp_cleanup_jobs WHERE (state='queued' AND next_attempt_at<=?)
      OR (state='running' AND lease_expires_at<=?) ORDER BY next_attempt_at,id LIMIT 1)
    RETURNING id,target_id,attempts`).bind(now + 600_000, now, now)
    .first<{ id: string; target_id: string; attempts: number }>()
  if (!job) return
  try {
    await completeMcpPurgeCleanup(env.DATA, job.target_id, new Date().toISOString())
    await db.prepare("UPDATE mcp_cleanup_jobs SET state='completed',lease_expires_at=NULL WHERE id=? AND attempts=?")
      .bind(job.id, job.attempts).run()
  } catch {
    console.warn(JSON.stringify({ event: 'mcp_cleanup_failed', targetId: job.target_id, attempts: job.attempts }))
    const next = now + Math.min(job.attempts, 10) * 60_000
    await db.prepare(`UPDATE mcp_cleanup_jobs SET state=?,lease_expires_at=NULL,next_attempt_at=?,failure_code='KV_CLEANUP_FAILED'
      WHERE id=? AND attempts=?`).bind(job.attempts >= 10 ? 'failed' : 'queued', next, job.id, job.attempts).run()
  }
}
