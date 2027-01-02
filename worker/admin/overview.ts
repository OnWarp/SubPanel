import type { AdminOverview, NotificationOverviewState, OverviewSystemStatus } from '../../shared/admin-overview.js'
import { liveNotificationEvents } from '../../shared/notification-events.js'
import { getSetting } from '../db/settings-repository.js'
import { connectionIsVerified, notificationSwitch } from '../notifications/delivery.js'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import {
  createCatalogRefreshJob, listCatalogRefreshAttempts, listCatalogRefreshItems, listCatalogRefreshJobs, readCatalogRefreshJob,
} from '../catalog/admin-actions.js'
import { overviewList } from './admin-actions.js'
import { executeWebAction } from '../admin/actions/web.js'
import { readNodeRefresh } from '../catalog/refresh-jobs.js'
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
      totalNodes: nodes.length,
      enabledNodes: nodes.filter(node => node.enabled).length,
      enabledSources: sources.filter(source => source.enabled).length,
      failedSources: sources.filter(source => source.lastErrorCode).length,
      monitoredSources: monitored.length,
      monitoredFailures: failures.length,
      latestFailureAt: failures.map(source => source.lastAttemptAt!).sort().at(-1) ?? null,
    }
  }
  const counts = (await env.DB.prepare(`SELECT (SELECT count(*) FROM nodes WHERE enabled=1) AS enabledNodes,
    (SELECT count(*) FROM nodes) AS totalNodes,
    count(*) FILTER (WHERE enabled=1) AS enabledSources,
    count(*) FILTER (WHERE last_error_code IS NOT NULL) AS failedSources,
    count(*) FILTER (WHERE enabled=1 AND type='remote' AND last_attempt_at IS NOT NULL) AS monitoredSources,
    count(*) FILTER (WHERE enabled=1 AND type='remote' AND last_error_code IS NOT NULL) AS monitoredFailures,
    max(last_attempt_at) FILTER (WHERE enabled=1 AND type='remote' AND last_error_code IS NOT NULL) AS latestFailureAt
    FROM sources`).first<{
    totalNodes: number; enabledNodes: number; enabledSources: number; failedSources: number; monitoredSources: number; monitoredFailures: number; latestFailureAt: string | null
  }>())!
  onDatabaseRead()
  return counts
}

async function userCounts(env: DataEnv, onDatabaseRead: () => void) {
  if (!await isModuleReady(env.DB, ACCOUNTS_D1_READY_KEY)) {
    const users = (await readAccountsKv(env.DATA)).users.filter(user => !user.deletedAt)
    return { enabled: users.filter(user => user.enabled).length, total: users.length }
  }
  const counts = await env.DB.prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE enabled=1) AS enabled
    FROM users WHERE deleted_at IS NULL`).first<{ total: number; enabled: number }>()
  onDatabaseRead()
  return counts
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
    collect(generatedAt, () => userCounts(env, onDatabaseRead)),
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
      totalNodes: counts?.totalNodes ?? null,
      enabledNodes: counts?.enabledNodes ?? null,
      enabledSources: counts?.enabledSources ?? null,
      totalUsers: users.data?.total ?? null,
      enabledUsers: users.data?.enabled ?? null,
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
adminOverviewRoutes.get('/overview', async c => c.json(await executeWebAction(c, overviewList, {})))

const jobs = '/catalog/refresh-jobs'

adminOverviewRoutes.get(jobs, async c => c.json(await executeWebAction(c, listCatalogRefreshJobs, {})))
adminOverviewRoutes.post(jobs, async c => {
  const { requestId } = await readJson(c, z.object({ requestId: z.uuid() }))
  const result = await executeWebAction(c, createCatalogRefreshJob, { requestId, key: requestId })
  return c.json({ job: result.job }, 202)
})

adminOverviewRoutes.get(`${jobs}/:id`, async c => c.json(await executeWebAction(c, readCatalogRefreshJob, { jobId: c.req.param('id') })))
adminOverviewRoutes.get(`${jobs}/:id/items`, async c => c.json(await executeWebAction(c, listCatalogRefreshItems, { jobId: c.req.param('id') })))

adminOverviewRoutes.get(`${jobs}/:id/attempts`, async c => {
  const beforeTime = c.req.query('beforeTime')
  const beforeId = c.req.query('beforeId')
  return c.json(await executeWebAction(c, listCatalogRefreshAttempts, {
    jobId: c.req.param('id'),
    ...(beforeTime !== undefined ? { beforeTime } : {}),
    ...(beforeId !== undefined ? { beforeId } : {}),
  }))
})
