import { createExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import notificationSql from '../../../migrations/0045_notification_tables.sql?raw'
import planSql from '../../../migrations/0031_plan_schema.sql?raw'
import refreshSql from '../../../migrations/0046_catalog_refresh_jobs.sql?raw'
import { readAdminOverview } from '../../../worker/admin/overview.js'
import { ACCOUNTS_D1_READY_KEY, markModuleReady } from '../../../worker/db/module-switch.js'
import { putSetting } from '../../../worker/db/settings-repository.js'
import { credentialHash } from '../../../worker/notifications/telegram.js'
import { DAY_MS } from '../../../worker/plans/expiry-window.js'
import { app } from '../../../worker/app.js'
import { createSource, refreshSource } from '../../../worker/catalog/import-service.js'
import { readCatalog } from '../../../worker/catalog/repository.js'
import { enqueueRefreshJob, getRefreshJob, readNodeRefresh, readRefreshDetails, runRefreshStep } from '../../../worker/catalog/refresh-jobs.js'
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
  await env.DB.batch([...splitSqlStatements(planSql), ...splitSqlStatements(notificationSql), ...splitSqlStatements(refreshSql)].map(sql => env.DB.prepare(sql)))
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
      metrics: { availability: 'available', collectedAt: expect.any(String), enabledNodes: 0, enabledSources: 0, enabledUsers: 1, expiringPlans: 0 },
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
    await runRefreshStep(env, job.id, async () => good())
    expect(await runRefreshStep(env, job.id, async () => bad())).toMatchObject({ status: 'partial', succeeded: 1, failed: 1 })
    expect(await readRefreshDetails(env.DB, job.id)).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ sourceId: second.id, outcome: 'failed', dataState: 'retained' })]),
    })
    await refreshSource(env, second.id, { refreshJobId: job.id, retry: true, fetcher: async () => good() })
    expect(await readRefreshDetails(env.DB, job.id)).toMatchObject({
      attempts: [expect.objectContaining({ sourceId: second.id, status: 'success', retry: 1 })],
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
