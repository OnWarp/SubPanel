import { resolveMailConfig } from '../accounts/email.js'
import { CATALOG_D1_READY_KEY, isModuleReady } from '../db/module-switch.js'
import { CRON_STALE_MS, readCronTasks } from './cron-task-status.js'

export const QUEUE_PENDING_LIMIT = 20

async function sourceReadiness(db: D1Database, now: number) {
  if (!await isModuleReady(db, CATALOG_D1_READY_KEY)) return null
  return db.prepare(`WITH enabled_sources AS (
    SELECT unixepoch(last_success_at) * 1000 AS success_at,
      unixepoch(created_at) * 1000 AS created_at, refresh_interval_minutes * 60000 AS period
    FROM sources WHERE type='remote' AND enabled=1
  ) SELECT count(*) AS enabledSourceCount,
      count(*) FILTER (WHERE ? - coalesce(success_at,created_at) > period) AS overdueSourceCount,
      count(*) FILTER (WHERE ? - coalesce(success_at,created_at) > 2 * period) AS staleSourceCount,
      min(success_at) AS oldestSuccessAt FROM enabled_sources`)
    .bind(now, now)
    .first<{ enabledSourceCount: number; overdueSourceCount: number; staleSourceCount: number; oldestSuccessAt: number | null }>()
}

export async function readReadiness(env: Env, now = Date.now()) {
  const unknown = {
    cron: { status: 'unknown' as const, lastSuccessAt: null, lastSuccessAgeSeconds: null, missed: null },
    sources: { status: 'unknown' as const, enabledSourceCount: null, overdueSourceCount: null,
      staleSourceCount: null, oldestSuccessAgeSeconds: null },
    queue: { status: 'unknown' as const, pendingCount: null },
    mail: { configured: null },
  }
  const age = (time: number | null) => time === null ? null : Math.max(0, Math.floor((now - time) / 1000))
  try {
    const [tasks, sourceRows, pendingCount, mail] = await Promise.all([
      readCronTasks(env.DB, now),
      sourceReadiness(env.DB, now),
      env.DB.prepare(`SELECT count(*) FROM catalog_refresh_items i
        JOIN catalog_refresh_jobs j ON j.id=i.job_id
        WHERE j.status IN ('queued','running') AND i.in_scope=1 AND i.outcome IS NULL`).first<number>('count(*)'),
      resolveMailConfig(),
    ])
    const refresh = tasks.find(task => task.task === 'source_refresh')!
    const cronStale = tasks.some(task =>
      task.missed || (task.firstScheduledAt !== null &&
        now - (task.lastSuccessAt ?? task.firstScheduledAt) > CRON_STALE_MS))
    const cron = {
      status: cronStale ? 'stale' as const : tasks.some(task => task.lastSuccessAt === null)
        ? 'unknown' as const : 'ok' as const,
      lastSuccessAt: refresh.lastSuccessAt,
      lastSuccessAgeSeconds: age(refresh.lastSuccessAt),
      missed: tasks.some(task => task.missed) ? true : tasks.some(task => task.missed === null) ? null : false,
    }
    const sources = sourceRows === null ? unknown.sources : {
      status: sourceRows.staleSourceCount > 0 ? 'stale' as const : 'ok' as const,
      enabledSourceCount: sourceRows.enabledSourceCount,
      overdueSourceCount: sourceRows.overdueSourceCount,
      staleSourceCount: sourceRows.staleSourceCount,
      oldestSuccessAgeSeconds: age(sourceRows.oldestSuccessAt),
    }
    const queue = pendingCount === null ? unknown.queue : {
      status: pendingCount >= QUEUE_PENDING_LIMIT ? 'backlogged' as const : 'ok' as const, pendingCount,
    }
    const status = cron.status === 'ok' && sources.status === 'ok' && queue.status === 'ok' && mail
      ? 'ok' as const : 'degraded' as const
    return { status, cron, sources, queue, mail: { configured: mail !== null } }
  } catch {
    return { status: 'down' as const, ...unknown }
  }
}
