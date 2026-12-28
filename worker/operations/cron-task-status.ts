export const CRON_PERIOD_MS = 15 * 60_000
export const CRON_STALE_MS = 2 * CRON_PERIOD_MS
export const cronTasks = [
  'source_refresh', 'activity_cleanup', 'retention_cleanup', 'mail_dispatch',
  'notification_dispatch', 'notification_center_dispatch', 'user_mail_scan',
  'membership_expiry', 'plan_assignments', 'plan_revokes', 'asset_cleanup', 'mcp_cleanup', 'provider_lifecycle',
] as const

type CronTask = typeof cronTasks[number]
type Outcome = { status: 'idle' | 'success' | 'failed'; errorCode?: string }

export async function trackCronTask(
  db: D1Database, task: CronTask, scheduledAt: number,
  run: () => Promise<Outcome | void>, clock = Date.now,
): Promise<void> {
  const started = await db.prepare(`INSERT INTO cron_task_status(task,scheduled_at,started_at,first_scheduled_at,status)
    VALUES(?,?,?,?,'running') ON CONFLICT(task) DO UPDATE SET
    scheduled_at=excluded.scheduled_at, started_at=excluded.started_at, finished_at=NULL,
    consecutive_failures=cron_task_status.consecutive_failures + (cron_task_status.status='running'),
    status='running', error_code=NULL
    WHERE excluded.scheduled_at > cron_task_status.scheduled_at`)
    .bind(task, scheduledAt, clock(), scheduledAt).run()
  if (!started.meta.changes) return

  let result: Outcome
  try {
    result = await run() ?? { status: 'success' }
  } catch {
    result = { status: 'failed', errorCode: 'CRON_TASK_FAILED' }
  }
  const finishedAt = clock()
  const failed = result.status === 'failed'
  await db.prepare(`UPDATE cron_task_status SET finished_at=?, status=?, error_code=?,
    last_success_at=coalesce(?,last_success_at),
    consecutive_failures=CASE WHEN ? THEN consecutive_failures+1 ELSE 0 END
    WHERE task=? AND scheduled_at=? AND status='running'`)
    .bind(finishedAt, result.status, result.errorCode ?? null, failed ? null : finishedAt,
      Number(failed), task, scheduledAt).run()
}

export async function readCronTasks(db: D1Database, now = Date.now()) {
  const { results } = await db.prepare('SELECT * FROM cron_task_status').all<{
    task: CronTask; scheduled_at: number; first_scheduled_at: number; started_at: number; finished_at: number | null
    status: 'running' | Outcome['status']; error_code: string | null
    last_success_at: number | null; consecutive_failures: number
  }>()
  const rows = new Map(results.map(row => [row.task, row]))
  return cronTasks.map(task => {
    const row = rows.get(task)
    return {
      task,
      status: row?.status ?? 'unknown' as const,
      scheduledAt: row?.scheduled_at ?? null,
      firstScheduledAt: row?.first_scheduled_at ?? null,
      startedAt: row?.started_at ?? null,
      finishedAt: row?.finished_at ?? null,
      errorCode: row?.error_code ?? null,
      lastSuccessAt: row?.last_success_at ?? null,
      missed: row ? now - row.scheduled_at > CRON_STALE_MS : null,
      consecutiveFailures: row?.consecutive_failures ?? 0,
    }
  })
}
