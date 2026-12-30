import type { RefreshJob } from '../../shared/admin-overview.js'
import { CATALOG_D1_READY_KEY, isModuleReady, type DataEnv } from '../db/module-switch.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { CatalogImportError, catalogSyncErrorCode, refreshSource } from './import-service.js'
import { RemoteFetchError } from './remote.js'
import { readCatalog } from './repository.js'

export const refreshStepSize = 2
const leaseMs = 150_000
const active = "status IN ('queued','running')"
const iso = (ms = Date.now()) => new Date(ms).toISOString()

export type RefreshJobStatus = RefreshJob['status']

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

function jobStatement(db: D1Database, selector: string) {
  return db.prepare(jobProjection + selector + ') GROUP BY j.id')
}

export async function listRefreshJobs(db: D1Database) {
  const { results } = await db.prepare(jobProjection + `SELECT id FROM catalog_refresh_jobs
    ORDER BY created_at DESC, id DESC LIMIT 20) GROUP BY j.id ORDER BY j.created_at DESC, j.id DESC`)
    .bind(iso()).all<RefreshJob>()
  return results
}

export async function getRefreshJob(db: D1Database, id: string) {
  const job = await jobStatement(db, 'SELECT ?2').bind(iso(), id).first<RefreshJob>()
  if (!job) throw apiError(404, 'REFRESH_JOB_NOT_FOUND', '拉取任务不存在')
  return job
}

export async function readNodeRefresh(db: D1Database, now: string) {
  const rows = await db.batch<RefreshJob>([
    jobStatement(db, `SELECT id FROM catalog_refresh_jobs WHERE ${active} AND lease_until > ?1`).bind(now),
    jobStatement(db, 'SELECT id FROM catalog_refresh_jobs WHERE started_at IS NOT NULL AND finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 1').bind(now),
    jobStatement(db, 'SELECT id FROM catalog_refresh_jobs WHERE started_at IS NULL AND finished_at IS NOT NULL ORDER BY finished_at DESC, id DESC LIMIT 1').bind(now),
    jobStatement(db, `SELECT id FROM catalog_refresh_jobs WHERE ${active} AND lease_until <= ?1`).bind(now),
    db.prepare("SELECT finished_at AS finishedAt FROM catalog_refresh_jobs WHERE status='success' ORDER BY finished_at DESC LIMIT 1"),
  ])
  const [current, lastCompleted, lastUnstarted, expiredJob, success] = rows.map(row => row.results[0] ?? null)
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

export async function submitRefreshJob(env: Env, requestId: string) {
  const existing = await env.DB.prepare('SELECT job_id FROM catalog_refresh_requests WHERE id=?')
    .bind(requestId).first<string>('job_id')
  if (existing) return { job: await getRefreshJob(env.DB, existing), created: false as const }
  const queue = env.CATALOG_REFRESH_QUEUE
  if (!queue) throw apiError(503, 'REFRESH_QUEUE_UNAVAILABLE', '拉取执行服务暂不可用')
  try {
    // Publish before creating the request so a saved job always has a durable wakeup.
    await queue.send({ requestId }, { delaySeconds: 1 })
  } catch {
    throw apiError(503, 'REFRESH_QUEUE_UNAVAILABLE', '拉取执行服务暂不可用')
  }
  return { job: await enqueueRefreshJob(env, requestId), created: true as const }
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

export async function runRefreshStep(env: DataEnv, id: string, fetcher?: typeof fetch, completed?: number) {
  const db = env.DB
  const now = Date.now()
  const claimed = await db.prepare(`UPDATE catalog_refresh_jobs
    SET status='running', working=1, started_at=coalesce(started_at,?), lease_until=?
    WHERE id=? AND ${active} AND working=0 AND lease_until > ?
      AND (? IS NULL OR ?=(SELECT count(*) FROM catalog_refresh_items
        WHERE job_id=? AND in_scope=1 AND outcome IS NOT NULL))`)
    .bind(iso(now), iso(now + leaseMs), id, iso(now), completed ?? null, completed ?? null, id).run()
  if (!claimed.meta.changes) return getRefreshJob(db, id)

  try {
    // KV has no atomic revision guard. Keep legacy writes serial.
    const limit = await isModuleReady(db, CATALOG_D1_READY_KEY) ? refreshStepSize : 1
    const { results: items } = await db.prepare(`SELECT source_id FROM catalog_refresh_items
      WHERE job_id=? AND outcome IS NULL ORDER BY source_id LIMIT ?`).bind(id, limit).all<{ source_id: string }>()
    if (!items.length) throw new Error('Refresh job has no pending source')
    const catalog = await readCatalog(env)
    const results = await Promise.allSettled(items.map(async item => {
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
      return { item, outcome, errorCode, dataState, changes, duration: Date.now() - now }
    }))
    // Wait for every sibling before releasing working, even after an unexpected failure.
    const finished = iso()
    const updates = results.filter(result => result.status === 'fulfilled').map(result => {
      const { item, outcome, errorCode, dataState, changes, duration } = result.value
      return db.prepare(`UPDATE catalog_refresh_items SET outcome=?,error_code=?,duration_ms=?,data_state=?,added=?,updated=?,removed=?
        WHERE job_id=? AND source_id=? AND outcome IS NULL AND EXISTS (SELECT 1 FROM catalog_refresh_jobs
          WHERE id=? AND status='running' AND working=1 AND lease_until>?)`)
        .bind(outcome, errorCode, duration, dataState, changes?.added ?? null, changes?.updated ?? null,
          changes?.removed ?? null, id, item.source_id, id, finished)
    })
    if (updates.length !== items.length) {
      // Preserve successful siblings so a retry cannot re-fetch them.
      await db.batch([...updates, db.prepare(`UPDATE catalog_refresh_jobs
        SET working=0,status='interrupted',finished_at=?,error_code='RUNNER_INTERRUPTED'
        WHERE id=? AND status='running' AND working=1 AND lease_until>?`).bind(finished, id, finished)])
      return getRefreshJob(db, id)
    }
    await db.batch([
      ...updates,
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

const retryEligible = `i.in_scope=1 AND i.outcome IS NOT 'success'
  AND (j.status NOT IN ('queued','running') OR j.lease_until<=?)
  AND NOT EXISTS (SELECT 1 FROM catalog_refresh_retry_operations o
    WHERE o.job_id=i.job_id AND o.source_id=i.source_id)
  AND NOT EXISTS (SELECT 1 FROM catalog_refresh_attempts a
    WHERE a.job_id=i.job_id AND a.source_id=i.source_id AND a.retry=1 AND a.status='success')`

const attemptColumns = `id, source_id AS sourceId, status, started_at AS startedAt,
  finished_at AS finishedAt, error_code AS errorCode, retry`

type Attempt = {
  id: string
  sourceId: string
  status: 'success' | 'failed' | 'cancelled'
  startedAt: string
  finishedAt: string
  errorCode: string | null
  retry: number
}

export async function readRefreshDetails(db: D1Database, id: string) {
  const { results } = await db.prepare(`SELECT i.source_id AS sourceId, i.name, i.in_scope AS inScope,
      i.outcome, i.error_code AS errorCode, i.duration_ms AS durationMs, i.data_state AS dataState,
      i.added, i.updated, i.removed, (${retryEligible}) AS canRetry,
      (SELECT json_object('id', a.id, 'sourceId', a.source_id, 'status', a.status, 'startedAt', a.started_at,
        'finishedAt', a.finished_at, 'errorCode', a.error_code, 'retry', a.retry)
        FROM catalog_refresh_attempts a WHERE a.job_id=i.job_id AND a.source_id=i.source_id AND a.retry=1
        ORDER BY a.started_at DESC, a.id DESC LIMIT 1) AS latestRetry,
      CASE WHEN o.id IS NULL OR EXISTS (SELECT 1 FROM catalog_refresh_attempts WHERE id=o.id) THEN NULL
        WHEN o.started_at<=? THEN 'interrupted' ELSE 'pending' END AS retryState
    FROM catalog_refresh_items i JOIN catalog_refresh_jobs j ON j.id=i.job_id
    LEFT JOIN catalog_refresh_retry_operations o ON o.job_id=i.job_id AND o.source_id=i.source_id
    WHERE i.job_id=? ORDER BY i.in_scope DESC, i.source_id`)
    .bind(iso(), iso(Date.now() - leaseMs), id).all<{
      canRetry: number
      latestRetry: string | null
      retryState: 'pending' | 'interrupted' | null
    }>()
  return { items: results.map(item => ({
    ...item,
    canRetry: !!item.canRetry,
    latestRetry: item.latestRetry ? JSON.parse(item.latestRetry) as Attempt : null,
  })) }
}

export async function readRefreshAttempts(db: D1Database, id: string, before?: { time: string; id: string }) {
  const pageSize = 50
  const query = db.prepare(`WITH history AS (
    SELECT ${attemptColumns} FROM catalog_refresh_attempts WHERE job_id=?1
    UNION ALL
    SELECT o.id, o.source_id, CASE WHEN o.started_at<=?2 THEN 'interrupted' ELSE 'pending' END,
      o.started_at, NULL, CASE WHEN o.started_at<=?2 THEN 'RUNNER_INTERRUPTED' END, 1
    FROM catalog_refresh_retry_operations o WHERE o.job_id=?1
      AND NOT EXISTS (SELECT 1 FROM catalog_refresh_attempts a WHERE a.id=o.id)
  )
  SELECT * FROM history ${before ? 'WHERE (startedAt,id)<(?4,?5)' : ''}
  ORDER BY startedAt DESC,id DESC LIMIT ?3`)
  const cutoff = iso(Date.now() - leaseMs)
  const { results } = await (before ? query.bind(id, cutoff, pageSize + 1, before.time, before.id)
    : query.bind(id, cutoff, pageSize + 1)).all<Attempt | (Omit<Attempt, 'status' | 'finishedAt'> & {
      status: 'pending' | 'interrupted'; finishedAt: null
    })>()
  const attempts = results.slice(0, pageSize)
  const last = attempts.at(-1)
  return { attempts, nextCursor: results.length > pageSize && last ? { time: last.startedAt, id: last.id } : null }
}

async function assertRefreshRetry(db: D1Database, id: string, sourceId: string) {
  await getRefreshJob(db, id)
  const operation = { id: crypto.randomUUID(), startedAt: iso() }
  const claim = await db.prepare(`INSERT INTO catalog_refresh_retry_operations (job_id,source_id,id,started_at)
    SELECT i.job_id,i.source_id,?,? FROM catalog_refresh_items i JOIN catalog_refresh_jobs j ON j.id=i.job_id
    WHERE i.job_id=? AND i.source_id=? AND ${retryEligible} ON CONFLICT(job_id,source_id) DO NOTHING`)
    .bind(operation.id, operation.startedAt, id, sourceId, operation.startedAt).run()
  if (claim.meta.changes) return { ...operation, claimed: true }
  const existing = await db.prepare(`SELECT id,started_at AS startedAt FROM catalog_refresh_retry_operations
    WHERE job_id=? AND source_id=?`).bind(id, sourceId).first<typeof operation>()
  if (!existing) throw apiError(409, 'REFRESH_RETRY_UNAVAILABLE', '该来源暂不可重试')
  return { ...existing, claimed: false }
}

export async function retryRefreshSource(env: DataEnv, id: string, sourceId: string, fetcher?: typeof fetch, clientIp?: string) {
  const operation = await assertRefreshRetry(env.DB, id, sourceId)
  if (operation.claimed) {
    try {
      await refreshSource(env, sourceId, {
        refreshJobId: id, retry: true, requireEnabled: true, refreshAttemptId: operation.id,
        now: operation.startedAt, fetcher, clientIp,
      })
    } catch (error) {
      const code = error instanceof ApiError ? error.code
        : error instanceof CatalogImportError || error instanceof RemoteFetchError ? catalogSyncErrorCode(error)
          : 'RUNNER_INTERRUPTED'
      await env.DB.prepare(`INSERT INTO catalog_refresh_attempts
        (id,job_id,source_id,started_at,finished_at,status,retry,error_code) VALUES (?,?,?,?,?,'failed',1,?)
        ON CONFLICT(id) DO NOTHING`).bind(operation.id, id, sourceId, operation.startedAt, iso(), code).run()
    }
  }

  const result = await env.DB.prepare(`SELECT status,error_code AS errorCode FROM catalog_refresh_attempts WHERE id=?`)
    .bind(operation.id).first<Pick<Attempt, 'status' | 'errorCode'>>()
  if (result) return { success: result.status === 'success', errorCode: result.errorCode }
  if (Date.parse(operation.startedAt) + leaseMs <= Date.now()) return { success: false, errorCode: 'RUNNER_INTERRUPTED' }
  return { success: false, pending: true }
}
