import type { DataEnv } from '../db/module-switch.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { CatalogImportError, catalogSyncErrorCode, refreshSource } from './import-service.js'
import { RemoteFetchError } from './remote.js'
import { readCatalog } from './repository.js'

const leaseMs = 150_000
const active = "status IN ('queued','running')"
const iso = (ms = Date.now()) => new Date(ms).toISOString()

export type RefreshJobStatus = 'queued' | 'running' | 'success' | 'partial' | 'failed' | 'interrupted' | 'empty'

type JobRow = {
  id: string
  trigger: 'manual' | 'scheduled'
  status: RefreshJobStatus
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  errorCode: string | null
  busy: number
  total: number
  succeeded: number
  failed: number
  skipped: number
  completed: number
}

const jobProjection = `SELECT j.id, trigger,
  CASE WHEN ${active} AND lease_until <= ?1 THEN 'interrupted' ELSE status END AS status,
  created_at AS createdAt, started_at AS startedAt,
  CASE WHEN ${active} AND lease_until <= ?1 THEN lease_until ELSE finished_at END AS finishedAt,
  CASE WHEN ${active} AND lease_until <= ?1 THEN 'RUNNER_INTERRUPTED' ELSE j.error_code END AS errorCode,
  (working=1 AND ${active} AND lease_until > ?1) AS busy,
  count(i.source_id) FILTER (WHERE i.in_scope=1) AS total,
  count(*) FILTER (WHERE outcome='success') AS succeeded,
  count(*) FILTER (WHERE outcome='failed') AS failed,
  count(*) FILTER (WHERE outcome='skipped') AS skipped,
  count(*) FILTER (WHERE i.in_scope=1 AND outcome IS NOT NULL) AS completed
  FROM catalog_refresh_jobs j LEFT JOIN catalog_refresh_items i ON i.job_id=j.id
  WHERE j.id IN (`

async function projectJob(db: D1Database, selector: string, now: string, id?: string) {
  const statement = db.prepare(jobProjection + selector + ') GROUP BY j.id')
  return (id === undefined ? statement.bind(now) : statement.bind(now, id)).first<JobRow>()
}

export async function listRefreshJobs(db: D1Database) {
  const { results } = await db.prepare(jobProjection + `SELECT id FROM catalog_refresh_jobs
    ORDER BY created_at DESC, id DESC LIMIT 20) GROUP BY j.id ORDER BY j.created_at DESC, j.id DESC`)
    .bind(iso()).all<JobRow>()
  return results
}

export async function getRefreshJob(db: D1Database, id: string) {
  const job = await projectJob(db, 'SELECT ?2', iso(), id)
  if (!job) throw apiError(404, 'REFRESH_JOB_NOT_FOUND', '拉取任务不存在')
  return job
}

export async function readNodeRefresh(db: D1Database, now: string) {
  const [current, lastCompleted, lastUnstarted, expiredJob, success] = await Promise.all([
    projectJob(db, `SELECT id FROM catalog_refresh_jobs WHERE ${active} AND lease_until > ?1`, now),
    projectJob(db, 'SELECT id FROM catalog_refresh_jobs WHERE started_at IS NOT NULL AND finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 1', now),
    projectJob(db, "SELECT id FROM catalog_refresh_jobs WHERE started_at IS NULL AND finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 1", now),
    projectJob(db, `SELECT id FROM catalog_refresh_jobs WHERE ${active} AND lease_until <= ?1`, now),
    db.prepare("SELECT finished_at AS finishedAt FROM catalog_refresh_jobs WHERE status='success' ORDER BY finished_at DESC LIMIT 1").first<{ finishedAt: string }>(),
  ])
  const completed = expiredJob?.startedAt && expiredJob.finishedAt! > (lastCompleted?.finishedAt ?? '')
    ? expiredJob : lastCompleted
  const latestUnstarted = expiredJob && !expiredJob.startedAt && expiredJob.finishedAt! > (lastUnstarted?.finishedAt ?? '')
    ? expiredJob : lastUnstarted
  return {
    current,
    lastCompleted: completed,
    lastAttempt: latestUnstarted && latestUnstarted.finishedAt! > (completed?.finishedAt ?? '') ? latestUnstarted : completed,
    lastAllSucceededAt: success?.finishedAt ?? null,
  }
}

export async function enqueueRefreshJob(env: DataEnv, requestId: string) {
  const db = env.DB
  const existing = await db.prepare('SELECT job_id FROM catalog_refresh_requests WHERE id=?').bind(requestId).first<string>('job_id')
  if (existing) return getRefreshJob(db, existing)
  const { sources } = await readCatalog(env)
  const scope = sources.map(source => ({
    id: source.id,
    name: source.name,
    reason: source.type !== 'remote' ? 'NOT_REMOTE' : !source.enabled ? 'SOURCE_DISABLED'
      : !source.encryptedUrl || !source.encryptedHeaders ? 'SOURCE_UNCONFIGURED' : null,
  }))
  const id = crypto.randomUUID()
  const now = Date.now()
  const timestamp = iso(now)
  const empty = !scope.some(source => !source.reason)
  const [, , , request] = await db.batch<{ job_id: string }>([
    db.prepare(`UPDATE catalog_refresh_jobs SET status='interrupted', finished_at=lease_until, working=0,
      error_code='RUNNER_INTERRUPTED' WHERE ${active} AND lease_until <= ?`).bind(timestamp),
    db.prepare(`INSERT INTO catalog_refresh_jobs (id,trigger,status,created_at,finished_at,lease_until)
      SELECT ?, 'manual', ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM catalog_refresh_requests WHERE id=?)
        AND NOT EXISTS (SELECT 1 FROM catalog_refresh_jobs WHERE ${active})`)
      .bind(id, empty ? 'empty' : 'queued', timestamp, empty ? timestamp : null, iso(now + leaseMs), requestId),
    db.prepare(`INSERT INTO catalog_refresh_items (job_id,source_id,name,in_scope,outcome,error_code)
      SELECT ?, value->>'id', value->>'name', (value->>'reason') IS NULL,
        CASE WHEN (value->>'reason') IS NOT NULL THEN 'skipped' END, value->>'reason'
      FROM json_each(?) WHERE EXISTS (SELECT 1 FROM catalog_refresh_jobs WHERE id=?)`)
      .bind(id, JSON.stringify(scope), id),
    db.prepare(`INSERT INTO catalog_refresh_requests (id,job_id)
      VALUES (?,coalesce((SELECT id FROM catalog_refresh_jobs WHERE id=?),
        (SELECT id FROM catalog_refresh_jobs WHERE ${active}),
        (SELECT job_id FROM catalog_refresh_requests WHERE id=?)))
      ON CONFLICT(id) DO UPDATE SET job_id=catalog_refresh_requests.job_id RETURNING job_id`).bind(requestId, id, requestId),
  ])
  return getRefreshJob(db, request.results[0].job_id)
}

export async function runRefreshStep(env: DataEnv, id: string, fetcher?: typeof fetch) {
  const db = env.DB
  const now = Date.now()
  const claimed = await db.prepare(`UPDATE catalog_refresh_jobs
    SET status='running', working=1, started_at=coalesce(started_at,?), lease_until=?
    WHERE id=? AND ${active} AND working=0 AND lease_until > ?`)
    .bind(iso(now), iso(now + leaseMs), id, iso(now)).run()
  if (!claimed.meta.changes) return getRefreshJob(db, id)

  try {
    const item = await db.prepare(`SELECT source_id FROM catalog_refresh_items
      WHERE job_id=? AND outcome IS NULL ORDER BY source_id LIMIT 1`).bind(id).first<{ source_id: string }>()
    if (!item) throw new Error('Refresh job has no pending source')
    const catalog = await readCatalog(env)
    const source = catalog.sources.find(source => source.id === item.source_id)
    const hadNodes = catalog.nodes.some(node => node.sourceIds.includes(item.source_id))
    let outcome = 'skipped'
    let errorCode: string | null = 'SOURCE_CHANGED'
    let dataState: string | null = null
    let changes: { added: number; updated: number; removed: number } | undefined
    if (source?.enabled && source.type === 'remote' && source.encryptedUrl && source.encryptedHeaders) {
      try {
        const result = await refreshSource(env, source.id, { fetcher, refreshJobId: id, requireEnabled: true })
        outcome = result.success ? 'success' : 'failed'
        errorCode = result.success ? null : result.errorCode ?? 'IMPORT_FAILED'
        dataState = result.success ? 'updated' : hadNodes ? 'retained' : 'no_data'
        changes = result.changes
      } catch (error) {
        if (error instanceof ApiError && error.code === 'CATALOG_WRITE_CONFLICT') errorCode = error.code
        else if (error instanceof CatalogImportError || error instanceof RemoteFetchError) errorCode = catalogSyncErrorCode(error)
        else throw error
        outcome = ['CATALOG_SYNC_BUSY', 'SOURCE_CHANGED', 'CATALOG_SOURCE_NOT_FOUND', 'CATALOG_SOURCE_TYPE_INVALID'].includes(errorCode)
          ? 'skipped' : 'failed'
        dataState = hadNodes ? 'retained' : 'no_data'
      }
    }
    const finished = iso()
    await db.batch([
      db.prepare(`UPDATE catalog_refresh_items SET outcome=?,error_code=?,duration_ms=?,data_state=?,added=?,updated=?,removed=?
        WHERE job_id=? AND source_id=? AND EXISTS (SELECT 1 FROM catalog_refresh_jobs
          WHERE id=? AND status='running' AND working=1 AND lease_until>?)`)
        .bind(outcome, errorCode, Date.now() - now, dataState, changes?.added ?? null, changes?.updated ?? null,
          changes?.removed ?? null, id, item.source_id, id, finished),
      db.prepare(`WITH totals AS (
        SELECT count(*) FILTER (WHERE outcome IS NULL) AS pending,
          count(*) FILTER (WHERE outcome='success') AS succeeded,
          count(*) FILTER (WHERE outcome='failed') AS failed,
          count(*) FILTER (WHERE outcome='skipped' AND in_scope=1) AS missed
        FROM catalog_refresh_items WHERE job_id=?
      )
      UPDATE catalog_refresh_jobs SET working=0, lease_until=?,
        finished_at=CASE WHEN pending=0 THEN ? END,
        status=CASE WHEN pending>0 THEN 'running' WHEN succeeded=0 THEN 'failed'
          WHEN failed+missed>0 THEN 'partial' ELSE 'success' END,
        error_code=CASE WHEN pending=0 AND failed+missed>0 THEN 'SOURCE_RESULTS_INCOMPLETE' END
      FROM totals WHERE id=? AND status='running' AND working=1 AND lease_until>?`)
        .bind(id, iso(Date.now() + leaseMs), finished, id, finished),
    ])
  } catch {
    await db.prepare(`UPDATE catalog_refresh_jobs SET working=0,status='interrupted',finished_at=?,
      error_code='RUNNER_INTERRUPTED' WHERE id=? AND status='running' AND working=1`).bind(iso(), id).run()
  }
  return getRefreshJob(db, id)
}

export async function readRefreshDetails(db: D1Database, id: string) {
  const [items, attempts] = await db.batch([
    db.prepare(`SELECT source_id AS sourceId, name, in_scope AS inScope, outcome, error_code AS errorCode,
      duration_ms AS durationMs, data_state AS dataState, added, updated, removed
      FROM catalog_refresh_items WHERE job_id=? ORDER BY in_scope DESC, source_id`).bind(id),
    db.prepare(`SELECT id, source_id AS sourceId, status, started_at AS startedAt, finished_at AS finishedAt,
      error_code AS errorCode, retry
      FROM catalog_refresh_attempts WHERE job_id=? AND retry=1 ORDER BY started_at DESC LIMIT 100`).bind(id),
  ])
  return { items: items.results, attempts: attempts.results }
}

export async function assertRefreshRetry(db: D1Database, id: string, sourceId: string) {
  const job = await getRefreshJob(db, id)
  if (job.status === 'queued' || job.status === 'running' || !await db.prepare(
    `SELECT 1 FROM catalog_refresh_items WHERE job_id=? AND source_id=? AND in_scope=1 AND outcome IS NOT 'success'`,
  ).bind(id, sourceId).first()) throw apiError(409, 'REFRESH_RETRY_UNAVAILABLE', '该来源暂不可重试')
}
