import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { enqueueRefreshJob, getRefreshJob, listRefreshJobs, readNodeRefresh, readRefreshDetails, runRefreshStep } from '../catalog/refresh-jobs.js'
import { readCatalogKv } from '../catalog/repository.js'
import { ACCOUNTS_D1_READY_KEY, CATALOG_D1_READY_KEY, isModuleReady, type DataEnv } from '../db/module-switch.js'
import { readAccountsKv } from '../accounts/repository.js'
import { readCronStatus } from '../operations/cron.js'
import { DAY_MS, expiringPlanInstances } from '../plans/expiry-window.js'
import { readJson } from '../platform/http.js'

async function collect<T>(collectedAt: string, read: () => Promise<T>) {
  try {
    return { availability: 'available' as const, collectedAt, data: await read() }
  } catch {
    return { availability: 'unavailable' as const, collectedAt, data: null }
  }
}

async function catalogCounts(env: DataEnv) {
  if (!await isModuleReady(env.DB, CATALOG_D1_READY_KEY)) {
    const { nodes, sources } = await readCatalogKv(env.DATA)
    const monitored = sources.filter(source => source.enabled && source.type === 'remote' && source.lastAttemptAt)
    const failures = monitored.filter(source => source.lastErrorCode)
    return {
      enabledNodes: nodes.filter(node => node.enabled).length,
      enabledSources: sources.filter(source => source.enabled).length,
      failedSources: sources.filter(source => source.lastErrorCode).length,
      monitoredSources: monitored.length,
      monitoredFailures: failures.length,
      latestFailureAt: failures.map(source => source.lastAttemptAt!).sort().at(-1) ?? null,
    }
  }
  return (await env.DB.prepare(`SELECT (SELECT count(*) FROM nodes WHERE enabled=1) AS enabledNodes,
    count(*) FILTER (WHERE enabled=1) AS enabledSources,
    count(*) FILTER (WHERE last_error_code IS NOT NULL) AS failedSources,
    count(*) FILTER (WHERE enabled=1 AND type='remote' AND last_attempt_at IS NOT NULL) AS monitoredSources,
    count(*) FILTER (WHERE enabled=1 AND type='remote' AND last_error_code IS NOT NULL) AS monitoredFailures,
    max(last_attempt_at) FILTER (WHERE enabled=1 AND type='remote' AND last_error_code IS NOT NULL) AS latestFailureAt
    FROM sources`).first<{
    enabledNodes: number; enabledSources: number; failedSources: number; monitoredSources: number; monitoredFailures: number; latestFailureAt: string | null
  }>())!
}

async function countEnabledUsers(env: DataEnv) {
  if (!await isModuleReady(env.DB, ACCOUNTS_D1_READY_KEY)) {
    return (await readAccountsKv(env.DATA)).users.filter(user => user.enabled && !user.deletedAt).length
  }
  return (await env.DB.prepare('SELECT count(*) AS count FROM users WHERE enabled=1 AND deleted_at IS NULL').first<number>('count')) ?? 0
}

function countExpiring(db: D1Database, now: number, end: number) {
  return db.prepare(`SELECT count(*) AS count FROM (${expiringPlanInstances}) b
    JOIN users u ON u.id=b.user_id WHERE u.enabled=1 AND u.deleted_at IS NULL`).bind(now, now, end).first<number>('count')
}

type SystemState = 'normal' | 'error' | 'disabled' | 'no_data' | 'stale'
function status(id: string, state: SystemState, collectedAt: string, reason?: string, observedAt?: string) {
  return { id, state, collectedAt, availability: state === 'no_data' || state === 'disabled' ? state : 'available', reason, observedAt }
}

export async function readAdminOverview(env: DataEnv, now = Date.now()) {
  const generatedAt = new Date(now).toISOString()
  const [catalog, users, week, day, nodeRefresh, cron] = await Promise.all([
    collect(generatedAt, () => catalogCounts(env)),
    collect(generatedAt, () => countEnabledUsers(env)),
    collect(generatedAt, () => countExpiring(env.DB, now, now + 7 * DAY_MS)),
    collect(generatedAt, () => countExpiring(env.DB, now, now + DAY_MS)),
    collect(generatedAt, () => readNodeRefresh(env.DB, generatedAt)),
    collect(generatedAt, () => readCronStatus(env.DATA)),
  ])
  const counts = catalog.data
  const cronRecord = cron.data
  const systemStatuses = [
    counts?.monitoredFailures
      ? status('sources', 'error', generatedAt, '有启用的远程来源刷新失败', counts.latestFailureAt ?? undefined)
      : status('sources', counts?.monitoredSources ? 'normal' : 'no_data', generatedAt,
        catalog.availability === 'unavailable' ? '来源状态读取失败' : undefined),
    cronRecord
      ? { ...status('scheduler', cronRecord.status === 'failed' ? 'error' : 'normal', generatedAt,
        cronRecord.status === 'failed' ? '最近一次单源调度失败' : cronRecord.status === 'idle' ? '当轮无到期来源' : '最近一次单源调度成功',
        cronRecord.finishedAt), startedAt: cronRecord.ranAt, sourceId: cronRecord.sourceId }
      : status('scheduler', 'no_data', generatedAt, cron.availability === 'unavailable' ? '调度状态读取失败' : undefined),
    status('database', 'no_data', generatedAt),
    status('notifications', 'disabled', generatedAt),
  ]
  const serviceAvailable = [catalog, users, week, day, nodeRefresh].some(block => block.availability === 'available')
  return {
    generatedAt,
    availability: serviceAvailable ? 'available' as const : 'unavailable' as const,
    metrics: {
      collectedAt: generatedAt,
      availability: [catalog, users, week].every(block => block.availability === 'available') ? 'available'
        : [catalog, users, week].some(block => block.availability === 'available') ? 'partial' : 'unavailable',
      enabledNodes: counts?.enabledNodes ?? null,
      enabledSources: counts?.enabledSources ?? null,
      enabledUsers: users.data,
      expiringPlans: week.data,
    },
    nodeRefresh,
    systemStatuses,
    attentionItems: {
      collectedAt: generatedAt,
      availability: catalog.availability === day.availability ? catalog.availability : 'partial',
      sourceFailures: counts?.failedSources ?? null,
      expiringPlans: day.data,
    },
    subscriptionAccess: { collectedAt: generatedAt, availability: 'no_data' as const },
  }
}

export const adminOverviewRoutes = new Hono<AppEnv>()
adminOverviewRoutes.get('/overview', async c => c.json(await readAdminOverview(c.env)))

const jobs = '/catalog/refresh-jobs'

// A background window can finish small runs after navigation. Longer runs use
// the same leased step from the progress screen, one bounded source per step.
async function runRefreshWindow(env: DataEnv, id: string) {
  const stopAt = Date.now() + 8_000
  let job = await runRefreshStep(env, id)
  while (job.status === 'running' && !job.busy && Date.now() < stopAt) {
    job = await runRefreshStep(env, id)
  }
  return job
}

adminOverviewRoutes.get(jobs, async c => c.json({ jobs: await listRefreshJobs(c.env.DB) }))
adminOverviewRoutes.post(jobs, async c => {
  const { requestId } = await readJson(c, z.object({ requestId: z.uuid() }))
  const job = await enqueueRefreshJob(c.env, requestId)
  if (job.status === 'queued') {
    c.executionCtx.waitUntil(runRefreshWindow(c.env, job.id).catch(() => console.warn('catalog_refresh_step_failed')))
  }
  return c.json({ job }, 202)
})
adminOverviewRoutes.get(`${jobs}/:id`, async c => c.json({ job: await getRefreshJob(c.env.DB, c.req.param('id')) }))
adminOverviewRoutes.post(`${jobs}/:id/run`, async c => {
  const step = runRefreshStep(c.env, c.req.param('id'))
  c.executionCtx.waitUntil(step.catch(() => {}))
  return c.json({ job: await step })
})
adminOverviewRoutes.get(`${jobs}/:id/items`, async c => {
  const job = await getRefreshJob(c.env.DB, c.req.param('id'))
  return c.json(await readRefreshDetails(c.env.DB, job.id))
})
