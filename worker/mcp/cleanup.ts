import { completeMcpPurgeCleanup } from '../accounts/purge-cleanup.js'

export async function runMcpCleanup(env: Env) {
  const { DB: db } = env
  const now = Date.now()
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
