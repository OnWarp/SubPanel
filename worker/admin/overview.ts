import { apiError } from '../platform/api-error.js'
import type { AdminOverview, NotificationOverviewState, OverviewSystemStatus } from '../../shared/admin-overview.js'
import { liveNotificationEvents } from '../../shared/notification-events.js'
import { getSetting } from '../db/settings-repository.js'
import { connectionIsVerified, notificationSwitch } from '../notifications/delivery.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { enqueueRefreshJob, getRefreshJob, listRefreshJobs, readNodeRefresh, readRefreshAttempts, readRefreshDetails } from '../catalog/refresh-jobs.js'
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

async function catalogCounts(env: DataEnv, onDatabaseRead: () => void) {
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
  const counts = (await env.DB.prepare(`SELECT (SELECT count(*) FROM nodes WHERE enabled=1) AS enabledNodes,
    count(*) FILTER (WHERE enabled=1) AS enabledSources,
    count(*) FILTER (WHERE last_error_code IS NOT NULL) AS failedSources,
    count(*) FILTER (WHERE enabled=1 AND type='remote' AND last_attempt_at IS NOT NULL) AS monitoredSources,
    count(*) FILTER (WHERE enabled=1 AND type='remote' AND last_error_code IS NOT NULL) AS monitoredFailures,
    max(last_attempt_at) FILTER (WHERE enabled=1 AND type='remote' AND last_error_code IS NOT NULL) AS latestFailureAt
    FROM sources`).first<{
    enabledNodes: number; enabledSources: number; failedSources: number; monitoredSources: number; monitoredFailures: number; latestFailureAt: string | null
  }>())!
  onDatabaseRead()
  return counts
}

async function countEnabledUsers(env: DataEnv, onDatabaseRead: () => void) {
  if (!await isModuleReady(env.DB, ACCOUNTS_D1_READY_KEY)) {
    return (await readAccountsKv(env.DATA)).users.filter(user => user.enabled && !user.deletedAt).length
  }
  const count = (await env.DB.prepare('SELECT count(*) AS count FROM users WHERE enabled=1 AND deleted_at IS NULL').first<number>('count')) ?? 0
  onDatabaseRead()
  return count
}

function countExpiring(db: D1Database, now: number, end: number) {
  return db.prepare(`SELECT count(*) AS count FROM (${expiringPlanInstances}) b
    JOIN users u ON u.id=b.user_id WHERE u.enabled=1 AND u.deleted_at IS NULL`).bind(now, now, end).first<number>('count')
}

async function readNotificationStatus(env: Env, onDatabaseRead: () => void) {
  const enabled = await getSetting(env.DB, notificationSwitch)
  onDatabaseRead()
  if (enabled !== 'true') return { state: 'unconfigured' as const }

  // Use the last terminal outcome per eligible target and event, scoped to
  // the current connection and address versions.
  const { results } = await env.DB.prepare(`SELECT c.secret_ref, c.credential_hash,
      o.status, o.delivered_at
    FROM notification_rules r
    JOIN notification_targets t ON t.id=r.target_id
    JOIN notification_connections c ON c.id=t.connection_id
    LEFT JOIN notification_outbox o ON o.id=(
      SELECT id FROM notification_outbox
      WHERE target_id=t.id AND event_key=r.event_key AND connection_version=c.version
        AND address_version=t.address_version AND status IN ('sent','failed')
      ORDER BY id DESC LIMIT 1
    )
    WHERE r.event_key IN (?,?) AND r.enabled=1 AND r.mode='immediate' AND r.outcome IN ('any','success')
      AND c.channel='telegram' AND c.verified_at IS NOT NULL
      AND t.enabled=1 AND t.verified_at IS NOT NULL AND t.verified_connection_version=c.version`)
    .bind(...liveNotificationEvents).all<{
      secret_ref: string; credential_hash: string | null; status: 'sent' | 'failed' | null; delivered_at: number | null
    }>()
  const verified = await Promise.all(results.map(row => connectionIsVerified(env, row)))
  const active = results.filter((_, index) => verified[index])
  const lastSent = active.reduce((latest, row) => Math.max(latest, row.delivered_at ?? 0), 0)
  const state: NotificationOverviewState = active.length === 0 ? 'unconfigured'
    : active.some(row => row.status === 'failed') ? 'failed'
    : active.some(row => row.status === 'sent') ? 'sent' : 'awaiting_delivery'
  return { state, observedAt: state === 'sent' && lastSent ? new Date(lastSent).toISOString() : undefined }
}

function status(id: OverviewSystemStatus['id'], state: OverviewSystemStatus['state'], collectedAt: string,
  reason?: string, observedAt?: string): OverviewSystemStatus {
  return {
    id, state, collectedAt, availability: state === 'no_data' || state === 'disabled' ? state : 'available',
    readAvailability: 'available', reason, observedAt,
  }
}

export async function readAdminOverview(env: Env, now = Date.now()): Promise<AdminOverview> {
  const generatedAt = new Date(now).toISOString()
  let databaseRead = false
  const onDatabaseRead = () => { databaseRead = true }
  const [catalog, users, week, day, nodeRefresh, cron, notifications] = await Promise.all([
    collect(generatedAt, () => catalogCounts(env, onDatabaseRead)),
    collect(generatedAt, () => countEnabledUsers(env, onDatabaseRead)),
    collect(generatedAt, () => countExpiring(env.DB, now, now + 7 * DAY_MS)),
    collect(generatedAt, () => countExpiring(env.DB, now, now + DAY_MS)),
    collect(generatedAt, () => readNodeRefresh(env.DB, generatedAt)),
    collect(generatedAt, () => readCronStatus(env.DATA)),
    collect(generatedAt, () => readNotificationStatus(env, onDatabaseRead)),
  ])
  const counts = catalog.data
  const cronRecord = cron.data
  const databaseAvailable = databaseRead || [week, day, nodeRefresh].some(block => block.availability === 'available')
  const notificationState = notifications.data?.state ?? 'unavailable'
  const notificationLegacyState = {
    unconfigured: 'disabled', awaiting_delivery: 'no_data', sent: 'normal', failed: 'error', unavailable: 'no_data',
  } as const
  const systemStatuses: OverviewSystemStatus[] = [
    counts?.monitoredFailures
      ? status('sources', 'error', generatedAt, '有启用的远程来源刷新失败', counts.latestFailureAt ?? undefined)
      : { ...status('sources', counts?.monitoredSources ? 'normal' : 'no_data', generatedAt,
        catalog.availability === 'unavailable' ? '来源状态读取失败' : undefined),
        ...(catalog.availability === 'unavailable' ? { readAvailability: catalog.availability } : {}) },
    cronRecord
      ? { ...status('scheduler', cronRecord.status === 'failed' ? 'error' : 'normal', generatedAt,
        cronRecord.status === 'failed' ? '最近一次单源调度失败' : cronRecord.status === 'idle' ? '当轮无到期来源' : '最近一次单源调度成功',
        cronRecord.finishedAt), startedAt: cronRecord.ranAt, sourceId: cronRecord.sourceId }
      : { ...status('scheduler', 'no_data', generatedAt, cron.availability === 'unavailable' ? '调度状态读取失败' : undefined),
        ...(cron.availability === 'unavailable' ? { readAvailability: cron.availability } : {}) },
    databaseAvailable ? status('database', 'normal', generatedAt)
      : { ...status('database', 'no_data', generatedAt, '数据库读取失败'), readAvailability: 'unavailable' },
    {
      ...status('notifications', notificationLegacyState[notificationState], generatedAt, undefined,
        notifications.data?.observedAt),
      ...(notificationState === 'unavailable' ? { readAvailability: 'unavailable' as const } : {}),
      notificationState,
    },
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

adminOverviewRoutes.get(jobs, async c => c.json({ jobs: await listRefreshJobs(c.env.DB) }))
adminOverviewRoutes.post(jobs, async c => {
  const { requestId } = await readJson(c, z.object({ requestId: z.uuid() }))
  const existing = await c.env.DB.prepare('SELECT job_id FROM catalog_refresh_requests WHERE id=?')
    .bind(requestId).first<string>('job_id')
  if (existing) return c.json({ job: await getRefreshJob(c.env.DB, existing) }, 202)
  const queue = c.env.CATALOG_REFRESH_QUEUE
  if (!queue) throw apiError(503, 'REFRESH_QUEUE_UNAVAILABLE', '拉取执行服务暂不可用')
  try {
    // Publish before creating the request so a saved job always has a durable wakeup.
    await queue.send({ requestId }, { delaySeconds: 1 })
  } catch {
    throw apiError(503, 'REFRESH_QUEUE_UNAVAILABLE', '拉取执行服务暂不可用')
  }
  return c.json({ job: await enqueueRefreshJob(c.env, requestId) }, 202)
})

adminOverviewRoutes.get(`${jobs}/:id`, async c => c.json({ job: await getRefreshJob(c.env.DB, c.req.param('id')) }))
adminOverviewRoutes.get(`${jobs}/:id/items`, async c => {
  const job = await getRefreshJob(c.env.DB, c.req.param('id'))
  return c.json(await readRefreshDetails(c.env.DB, job.id))
})

adminOverviewRoutes.get(`${jobs}/:id/attempts`, async c => {
  const job = await getRefreshJob(c.env.DB, c.req.param('id'))
  const parsed = z.object({ time: z.iso.datetime(), id: z.uuid() }).optional().safeParse(
    c.req.query('beforeTime') !== undefined || c.req.query('beforeId') !== undefined
      ? { time: c.req.query('beforeTime'), id: c.req.query('beforeId') } : undefined,
  )
  if (!parsed.success) throw apiError(400, 'REFRESH_CURSOR_INVALID', '尝试记录游标无效')
  return c.json(await readRefreshAttempts(c.env.DB, job.id, parsed.data))
})
