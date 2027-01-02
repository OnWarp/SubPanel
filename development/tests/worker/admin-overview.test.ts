import { createExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import notificationSql from '../../../migrations/0045_notification_tables.sql?raw'
import planSql from '../../../migrations/0031_plan_schema.sql?raw'
import retrySql from '../../../migrations/0047_catalog_refresh_retry_operations.sql?raw'
import refreshSql from '../../../migrations/0046_catalog_refresh_jobs.sql?raw'
import { readAdminOverview } from '../../../worker/admin/overview.js'
import { readOverviewRemoteSources } from '../../../worker/catalog/source-overview.js'
import { ACCOUNTS_D1_READY_KEY, markModuleReady } from '../../../worker/db/module-switch.js'
import { putSetting } from '../../../worker/db/settings-repository.js'
import { credentialHash } from '../../../worker/notifications/telegram.js'
import { DAY_MS } from '../../../worker/plans/expiry-window.js'
import { app } from '../../../worker/app.js'
import { createSource } from '../../../worker/catalog/import-service.js'
import { readCatalog } from '../../../worker/catalog/repository.js'
import { enqueueRefreshJob, getRefreshJob, readNodeRefresh, readRefreshAttempts, readRefreshDetails, retryRefreshSource, runRefreshStep } from '../../../worker/catalog/refresh-jobs.js'
import { consumeRefreshMessage, handleRefreshQueue, type RefreshMessage } from '../../../worker/catalog/refresh-queue.js'
import { emptyDatabase, splitSqlStatements } from './d1.js'
import { enableD1Modules, login, resetData, setupAdmin, TEST_ORIGIN } from './helpers.js'

const good = () => new Response(`ss://${btoa('aes-128-gcm:password')}@nodes.example.com:8388#Node`)
const bad = () => new Response('unavailable', { status: 503 })

async function source(name: string, enabled = true) {
  return (await createSource(env, {
    type: 'remote', name, enabled, url: `https://${name}.example.com/source`,
    refreshIntervalMinutes: 15, deferSync: true,
  })).source
}

beforeEach(async () => {
  await resetData()
  await emptyDatabase()
  await enableD1Modules()
  await env.DB.batch([...splitSqlStatements(planSql), ...splitSqlStatements(notificationSql), ...splitSqlStatements(refreshSql), ...splitSqlStatements(retrySql)].map(sql => env.DB.prepare(sql)))
})

describe('administrator overview', () => {
  it('requires authentication and returns independent blocks and first-use values', async () => {
    const path = `${TEST_ORIGIN}/api/admin/overview`
    expect((await app.fetch(new Request(path), env, createExecutionContext())).status).toBe(401)
    await setupAdmin()
    const response = await app.fetch(new Request(path, { headers: { cookie: await login() } }), env, createExecutionContext())
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({
      generatedAt: expect.any(String),
      metrics: { availability: 'available', collectedAt: expect.any(String), totalNodes: 0, enabledNodes: 0, enabledSources: 0, totalUsers: 1, enabledUsers: 1, expiringPlans: 0 },
      nodeRefresh: { availability: 'available', collectedAt: expect.any(String),
        data: { current: null, lastCompleted: null, lastAllSucceededAt: null } },
      systemStatuses: expect.arrayContaining([
        expect.objectContaining({ id: 'sources', state: 'no_data' }),
        expect.objectContaining({ id: 'notifications', state: 'disabled', notificationState: 'unconfigured' }),
        expect.objectContaining({ id: 'database', state: 'normal' }),
      ]),
      attentionItems: { sourceFailures: 0, expiringPlans: 0 },
      subscriptionAccess: { availability: 'no_data' },
    })
  })

  it('keeps page-open audit entries out of the recent-activity preview only', async () => {
    await setupAdmin()
    const cookie = await login()
    const read = (path: string) => app.fetch(new Request(TEST_ORIGIN + path, { headers: { cookie } }), env, createExecutionContext())
    await env.DB.prepare(`INSERT INTO audit_logs(id, action, target_type, detail, created_at)
      VALUES ('audit-change', 'catalog.source.update', 'source', '{}', ?)`).bind(new Date().toISOString()).run()
    expect((await read('/api/admin/overview')).status).toBe(200)
    const overview = await read('/api/admin/audit-logs?pageSize=5&view=overview')
    expect(overview.status).toBe(200)
    const { logs } = await overview.json<{ logs: { action: string; target_type: string }[] }>()
    expect(logs.map(log => log.action)).toContain('catalog.source.update')
    expect(logs.every(log => log.target_type !== 'admin_action')).toBe(true)
    const audit = await read('/api/admin/audit-logs')
    expect(await audit.json()).toMatchObject({ logs: expect.arrayContaining([expect.objectContaining({ action: 'overview_list' })]) })
  })

  it('counts remote sources and limits the failure-first preview to safe fields', async () => {
    const failed = await source('failed')
    await source('disabled', false)
    for (const name of ['alpha', 'beta', 'gamma', 'delta']) await source(name)
    const lastAttemptAt = new Date().toISOString()
    await env.DB.prepare("UPDATE sources SET last_attempt_at=?, last_error_code='UPSTREAM_ERROR' WHERE id=?")
      .bind(lastAttemptAt, failed.id).run()
    const result = await readOverviewRemoteSources(env)
    expect(result).toMatchObject({ total: 6, enabled: 5 })
    expect(result.recent).toHaveLength(5)
    expect(result.recent[0]).toEqual({ id: failed.id, name: 'failed', enabled: true, lastAttemptAt, failed: true })
  })

  it('distinguishes notification states and ignores obsolete and disabled deliveries', async () => {
    const now = Date.now()
    const credential = '123:fixture'
    const overviewEnv = { DATA: env.DATA, DB: env.DB, TELEGRAM_BOT_TEST: credential } as Env
    const notification = async () => (await readAdminOverview(overviewEnv, now)).systemStatuses.find(row => row.id === 'notifications')
    expect(await notification()).toMatchObject({ notificationState: 'unconfigured' })
    await putSetting(env.DB, 'notifications_enabled', true)
    const addTarget = (id: string) => env.DB.batch([
      env.DB.prepare(`INSERT INTO notification_targets
        (id,connection_id,name,address,enabled,verified_at,verified_connection_version)
        VALUES (?,'connection',?,'123',1,?,1)`).bind(id, id, now),
      env.DB.prepare(`INSERT INTO notification_rules(target_id,event_key,enabled)
        VALUES (?,'user.registered',1)`).bind(id),
    ])
    await env.DB.prepare(`INSERT INTO notification_connections
      (id,channel,name,secret_ref,verified_at,credential_hash)
      VALUES ('connection','telegram','test','TELEGRAM_BOT_TEST',?,?)`).bind(now, await credentialHash(credential)).run()
    await addTarget('current')
    await addTarget('old')
    expect(await notification()).toMatchObject({ notificationState: 'awaiting_delivery' })
    const deliver = (target: string, status: 'sent' | 'failed', addressVersion = 1) => env.DB.prepare(`INSERT INTO notification_outbox
      (target_id,event_id,event_key,dedupe_key,connection_version,address_version,snapshot,created_at,expires_at,next_attempt_at,status,delivered_at)
      VALUES (?,'event','user.registered',?,1,?,'{}',?,?,?,?,?)`)
      .bind(target, crypto.randomUUID(), addressVersion, now, now + DAY_MS, now, status, status === 'sent' ? now : null).run()
    await deliver('current', 'sent')
    expect(await notification()).toMatchObject({ notificationState: 'sent', observedAt: new Date(now).toISOString() })
    await deliver('old', 'failed')
    expect(await notification()).toMatchObject({ notificationState: 'failed' })
    await env.DB.prepare("UPDATE notification_targets SET enabled=0 WHERE id='old'").run()
    await deliver('current', 'failed', 2)
    expect(await notification()).toMatchObject({ notificationState: 'sent' })
    await env.DB.prepare("UPDATE notification_connections SET credential_hash='rotated'").run()
    expect(await notification()).toMatchObject({ notificationState: 'unconfigured' })
    await env.DB.prepare('DROP TABLE notification_outbox').run()
    const result = await readAdminOverview(overviewEnv, now)
    expect(result.systemStatuses).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'notifications', notificationState: 'unavailable', readAvailability: 'unavailable' }),
      expect.objectContaining({ id: 'database', state: 'normal' }),
    ]))
    expect(result.metrics.expiringPlans).toBe(0)
  })

  it('counts three expiring instances and drills down to the two matching users with dates', async () => {
    await markModuleReady(env.DB, ACCOUNTS_D1_READY_KEY)
    await setupAdmin()
    const now = Date.now()
    const timestamp = new Date(now).toISOString()
    for (const id of ['usr_2', 'usr_3']) {
      await env.DB.prepare(`INSERT INTO users (id,username,role,enabled,password_algorithm,password_iterations,
        password_salt,password_hash,session_version,created_at,updated_at)
        SELECT ?,?,'user',1,password_algorithm,password_iterations,password_salt,password_hash,0,?,?
        FROM users WHERE id='usr_1'`).bind(id, id, timestamp, timestamp).run()
    }
    const fixtures = [
      { id: 'p1', user: 'usr_2', name: '套餐一', expiresAt: now + 2 * DAY_MS },
      { id: 'p2', user: 'usr_2', name: '套餐二', expiresAt: now + 3 * DAY_MS },
      { id: 'p3', user: 'usr_3', name: '套餐三', expiresAt: now + 6 * DAY_MS },
      { id: 'p4', user: 'usr_3', name: '窗口外', expiresAt: now + 8 * DAY_MS },
    ]
    for (const fixture of fixtures) {
      await env.DB.batch([
        env.DB.prepare('INSERT INTO plan_definitions (id,name,created_at,updated_at) VALUES (?,?,?,?)')
          .bind(fixture.id, fixture.name, timestamp, timestamp),
        env.DB.prepare(`INSERT INTO user_plans (id,user_id,plan_id,starts_at,expires_at,status,source,created_at,updated_at)
          VALUES (?,?,?,?,?,'active','admin',?,?)`)
          .bind(fixture.id, fixture.user, fixture.id, now, fixture.expiresAt, timestamp, timestamp),
      ])
    }
    expect((await readAdminOverview(env, now)).metrics.expiringPlans).toBe(3)
    const response = await app.fetch(new Request(`${TEST_ORIGIN}/api/admin/users?expiry=plans-7d`, {
      headers: { cookie: await login() },
    }), env, createExecutionContext())
    expect(response.status).toBe(200)
    const plan = ({ id, name, expiresAt }: typeof fixtures[number]) => ({ id, name, expiresAt })
    expect(await response.json()).toMatchObject({ total: 2, users: [
      { id: 'usr_2', expiringPlans: fixtures.slice(0, 2).map(plan) },
      { id: 'usr_3', expiringPlans: [plan(fixtures[2])] },
    ] })
  })

  it('reports a failed attention query independently from a successful zero count', async () => {
    await env.DB.prepare('ALTER TABLE sources RENAME COLUMN last_error_code TO missing_error_code').run()
    const result = await readAdminOverview(env)
    expect(result.availability).toBe('available')
    expect(result.attentionItems).toMatchObject({ availability: 'partial', sourceFailures: null, expiringPlans: 0 })
  })

  it('records exclusions without calling a source or marking the round successful', async () => {
    const disabled = await source('disabled', false)
    const job = await enqueueRefreshJob(env, crypto.randomUUID())
    expect(job).toMatchObject({ status: 'empty', total: 0, skipped: 1, startedAt: null })
    expect(await readRefreshDetails(env.DB, job.id)).toMatchObject({
      items: [{ sourceId: disabled.id, errorCode: 'SOURCE_DISABLED' }],
    })
    expect(await readNodeRefresh(env.DB, new Date().toISOString())).toMatchObject({
      lastCompleted: null, lastAttempt: { status: 'empty' }, lastAllSucceededAt: null,
    })
  })

  it('coalesces simultaneous triggers, rejects double execution and retains the request mapping', async () => {
    await source('one')
    const ids = [crypto.randomUUID(), crypto.randomUUID()]
    const [job, duplicate] = await Promise.all(ids.map(id => enqueueRefreshJob(env, id)))
    expect(duplicate.id).toBe(job.id)
    const fetcher = vi.fn<typeof fetch>(async () => good())
    await Promise.all([runRefreshStep(env, job.id, fetcher), runRefreshStep(env, job.id, fetcher)])
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(await getRefreshJob(env.DB, job.id)).toMatchObject({ status: 'success', succeeded: 1 })
    for (const id of ids) expect((await enqueueRefreshJob(env, id)).id).toBe(job.id)
  })

  it('tracks full, partial and failed rounds, preserves nodes, and links a retry without rewriting history', async () => {
    const first = await source('one')
    const second = await source('two')
    const success = await enqueueRefreshJob(env, crypto.randomUUID())
    await runRefreshStep(env, success.id, async () => good())
    const completed = await runRefreshStep(env, success.id, async () => good())
    expect(completed).toMatchObject({ status: 'success', succeeded: 2, failed: 0 })

    const job = await enqueueRefreshJob(env, crypto.randomUUID())
    expect(await runRefreshStep(env, job.id, async input => String(input).includes('two.example.com') ? bad() : good())).toMatchObject({ status: 'partial', succeeded: 1, failed: 1 })
    expect(await readRefreshDetails(env.DB, job.id)).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ sourceId: second.id, outcome: 'failed', dataState: 'retained' })]),
    })
    await retryRefreshSource(env, job.id, second.id, async () => good())
    expect(await readRefreshDetails(env.DB, job.id)).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({
        sourceId: second.id, canRetry: false, latestRetry: expect.objectContaining({ status: 'success', retry: 1 }),
      })]),
    })
    expect(await getRefreshJob(env.DB, job.id)).toMatchObject({ status: 'partial' })

    const failed = await enqueueRefreshJob(env, crypto.randomUUID())
    await runRefreshStep(env, failed.id, async () => bad())
    expect(await runRefreshStep(env, failed.id, async () => bad())).toMatchObject({ status: 'failed', succeeded: 0, failed: 2 })
    expect((await readCatalog(env)).nodes.flatMap(node => node.sourceIds)).toEqual(expect.arrayContaining([first.id, second.id]))
    expect(await readNodeRefresh(env.DB, new Date().toISOString())).toMatchObject({
      lastCompleted: { id: failed.id }, lastAllSucceededAt: completed.finishedAt,
    })
  })

  it('reports an expired running task as interrupted and releases the global slot for a new trigger', async () => {
    await source('one')
    const job = await enqueueRefreshJob(env, crypto.randomUUID())
    const expired = new Date(Date.now() - 180_000).toISOString()
    await env.DB.prepare(`UPDATE catalog_refresh_jobs SET status='running', working=1,
      started_at=?, lease_until=? WHERE id=?`).bind(expired, expired, job.id).run()
    expect(await readNodeRefresh(env.DB, new Date().toISOString())).toMatchObject({
      current: null, lastCompleted: { id: job.id, status: 'interrupted' }, lastAllSucceededAt: null,
    })
    expect((await enqueueRefreshJob(env, crypto.randomUUID())).id).not.toBe(job.id)
    expect(await getRefreshJob(env.DB, job.id)).toMatchObject({ status: 'interrupted', errorCode: 'RUNNER_INTERRUPTED' })
  })
})


function queueFixture() {
  const messages: RefreshMessage[] = []
  const send = vi.fn<Queue<RefreshMessage>['send']>(async body => {
    messages.push(body)
    return {} as QueueSendResponse
  })
  return { messages, send }
}

describe('catalog refresh queue and retry operations', () => {
  it('publishes before storing the job and advances a slow batch after the admin leaves', async () => {
    await source('one')
    await source('two')
    await source('three')
    await setupAdmin()
    const queue = queueFixture()
    const routeEnv = { ...env, CATALOG_REFRESH_QUEUE: queue }
    const cookie = await login()
    const requestId = crypto.randomUUID()
    const response = await app.fetch(new Request(`${TEST_ORIGIN}/api/admin/catalog/refresh-jobs`, {
      method: 'POST', headers: { cookie, origin: TEST_ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ requestId }),
    }), routeEnv, createExecutionContext())
    expect(response.status).toBe(202)
    const { job } = await response.json<{ job: { id: string } }>()
    expect(queue.messages).toEqual([{ requestId }])
    const wallTime = Date.now
    let elapsed = 0
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => wallTime() + elapsed)
    try {
      const fetcher = vi.fn<typeof fetch>(async () => {
        elapsed += 9000
        return good()
      })
      while (queue.messages.length > 0) {
        expect(await consumeRefreshMessage(env, queue, queue.messages.shift()!, fetcher)).toBe(true)
      }
      expect(fetcher).toHaveBeenCalledTimes(3)
      expect(elapsed).toBeGreaterThan(8000)
      expect(await getRefreshJob(env.DB, job.id)).toMatchObject({ status: 'success', completed: 3 })
      expect(queue.send).toHaveBeenCalledTimes(2)
    } finally {
      clock.mockRestore()
    }
  })

  it('deduplicates delivery and republishes after an interruption between commit and send', async () => {
    await source('one')
    await source('two')
    await source('three')
    const job = await enqueueRefreshJob(env, crypto.randomUUID())
    const first = { jobId: job.id, completed: 0 }
    const queue = queueFixture()
    const fetcher = vi.fn<typeof fetch>(async () => good())
    queue.send.mockRejectedValueOnce(new Error('consumer interrupted before publishing successor'))
    await expect(consumeRefreshMessage(env, queue, first, fetcher)).rejects.toThrow('consumer interrupted')
    expect(await getRefreshJob(env.DB, job.id)).toMatchObject({ completed: 2 })
    expect(await consumeRefreshMessage(env, queue, first, fetcher)).toBe(true)
    const next = queue.messages[0]
    await Promise.all([consumeRefreshMessage(env, queue, next, fetcher), consumeRefreshMessage(env, queue, next, fetcher)])
    expect(await consumeRefreshMessage(env, queue, next, fetcher)).toBe(true)
    expect(await consumeRefreshMessage(env, queue, first, fetcher)).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect((await readRefreshAttempts(env.DB, job.id)).attempts).toHaveLength(3)
    expect(await getRefreshJob(env.DB, job.id)).toMatchObject({ status: 'success', completed: 3 })
  })

  it('backs off while an abandoned claim is leased and acknowledges it once interrupted', async () => {
    await source('one')
    const job = await enqueueRefreshJob(env, crypto.randomUUID())
    await env.DB.prepare("UPDATE catalog_refresh_jobs SET status='running', working=1 WHERE id=?").bind(job.id).run()
    const queue = queueFixture()
    const message = { body: { jobId: job.id, completed: 0 }, attempts: 1, ack: vi.fn(), retry: vi.fn() }
    const batch = { queue: 'subpanel-catalog-refresh', messages: [message] } as unknown as MessageBatch<RefreshMessage>
    const queueEnv = { ...env, CATALOG_REFRESH_QUEUE: queue }
    await handleRefreshQueue(batch, queueEnv)
    expect(message.retry).toHaveBeenCalledWith({ delaySeconds: 30 })
    expect(message.ack).not.toHaveBeenCalled()
    await env.DB.prepare('UPDATE catalog_refresh_jobs SET lease_until=? WHERE id=?')
      .bind(new Date(Date.now() - 1000).toISOString(), job.id).run()
    await handleRefreshQueue(batch, queueEnv)
    expect(message.ack).toHaveBeenCalledTimes(1)
    expect(queue.send).not.toHaveBeenCalled()
    expect((await readRefreshAttempts(env.DB, job.id)).attempts).toHaveLength(0)
    expect(await getRefreshJob(env.DB, job.id)).toMatchObject({ status: 'interrupted', completed: 0 })
  })

  it('reuses the concurrent retry result and keeps it visible beyond 100 newer attempts', async () => {
    const first = await source('one')
    const second = await source('two')
    const job = await enqueueRefreshJob(env, crypto.randomUUID())
    await runRefreshStep(env, job.id, async () => bad())
    await runRefreshStep(env, job.id, async () => bad())
    expect((await readRefreshDetails(env.DB, job.id)).items).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceId: first.id, canRetry: true, latestRetry: null }),
    ]))
    const entered = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<Response>()
    const fetcher = vi.fn<typeof fetch>(() => {
      entered.resolve()
      return finish.promise
    })
    const running = retryRefreshSource(env, job.id, first.id, fetcher)
    await entered.promise
    expect(await retryRefreshSource(env, job.id, first.id, fetcher)).toMatchObject({ pending: true })
    const during = await readRefreshDetails(env.DB, job.id)
    expect(during.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceId: first.id, canRetry: false, retryState: 'pending' }),
    ]))
    finish.resolve(good())
    const result = await running
    expect(result).toMatchObject({ success: true })
    expect(await retryRefreshSource(env, job.id, first.id, fetcher)).toEqual(result)
    expect(fetcher).toHaveBeenCalledTimes(1)

    const startedAt = new Date(Date.now() + 1000).toISOString()
    await env.DB.batch(Array.from({ length: 105 }, () => env.DB.prepare(`INSERT INTO catalog_refresh_attempts
      (id,job_id,source_id,started_at,finished_at,status,retry) VALUES (?,?,?,?,?,'failed',1)`)
      .bind(crypto.randomUUID(), job.id, second.id, startedAt, startedAt)))
    expect(await readRefreshDetails(env.DB, job.id)).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({
        sourceId: first.id, canRetry: false, latestRetry: expect.objectContaining({ status: 'success' }),
      })]),
    })
    const pageOne = await readRefreshAttempts(env.DB, job.id)
    const pageTwo = await readRefreshAttempts(env.DB, job.id, pageOne.nextCursor!)
    const pageThree = await readRefreshAttempts(env.DB, job.id, pageTwo.nextCursor!)
    expect([pageOne.attempts.length, pageTwo.attempts.length, pageThree.attempts.length]).toEqual([50, 50, 8])
    expect(pageThree.nextCursor).toBeNull()
    expect(new Set([...pageOne.attempts, ...pageTwo.attempts, ...pageThree.attempts].map(attempt => attempt.id)).size).toBe(108)
  })
})

it('overlaps two fetches per claim and ignores duplicate progress', async () => {
  for (const name of ['one', 'two', 'three']) await source(name)
  const job = await enqueueRefreshJob(env, crypto.randomUUID())
  let active = 0
  let peak = 0
  const fetcher = vi.fn<typeof fetch>(async () => {
    peak = Math.max(peak, ++active)
    await new Promise(resolve => setTimeout(resolve, 80))
    active--
    return good()
  })
  await Promise.all([0, 0].map(progress => runRefreshStep(env, job.id, fetcher, progress)))
  expect(peak).toBe(2)
  expect(await runRefreshStep(env, job.id, fetcher, 0)).toMatchObject({ completed: 2, succeeded: 2 })
  expect(await runRefreshStep(env, job.id, fetcher, 2)).toMatchObject({ status: 'success', succeeded: 3 })
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('keeps the successful sibling ineligible for retry if another attempt cannot be recorded', async () => {
  const first = await source('one')
  const second = await source('two')
  const job = await enqueueRefreshJob(env, crypto.randomUUID())
  await env.DB.prepare(`CREATE TRIGGER reject_attempt BEFORE INSERT ON catalog_refresh_attempts
    WHEN NEW.source_id='src_1' BEGIN SELECT RAISE(ABORT,'attempt unavailable'); END`).run()
  try {
    expect(first.id).toBe('src_1')
    expect(await runRefreshStep(env, job.id, async () => good())).toMatchObject({ status: 'interrupted', succeeded: 1 })
    await expect(retryRefreshSource(env, job.id, second.id, async () => good()))
      .rejects.toMatchObject({ code: 'REFRESH_RETRY_UNAVAILABLE' })
  } finally {
    await env.DB.prepare('DROP TRIGGER reject_attempt').run()
  }
})
