import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import planSql from '../../../migrations/0031_plan_schema.sql?raw'
import refreshSql from '../../../migrations/0046_catalog_refresh_jobs.sql?raw'
import { emptyDatabase, splitSqlStatements } from './d1.js'
import { app } from '../../../worker/app.js'
import { readCronTasks, trackCronTask, CRON_PERIOD_MS, CRON_STALE_MS } from '../../../worker/operations/cron-task-status.js'
import { checkReadinessAlert } from '../../../worker/operations/readiness-alerts.js'
import { readReadiness } from '../../../worker/operations/readiness.js'
import { enableD1Modules, TEST_ORIGIN } from './helpers.js'

const now = Date.parse('2026-07-25T00:00:00Z')

beforeEach(async () => {
  await emptyDatabase()
  await enableD1Modules()
  await env.DB.batch([...splitSqlStatements(planSql), ...splitSqlStatements(refreshSql)].map(sql => env.DB.prepare(sql)))
})

describe('Task status and readiness', () => {
  it('records start and completion, deduplicates ticks and clears consecutive failures on recovery', async () => {
    const run = vi.fn(async () => {
      expect((await readCronTasks(env.DB, now))[0]).toMatchObject({ status: 'running', startedAt: now })
      throw new Error('redacted exception')
    })
    await trackCronTask(env.DB, 'source_refresh', now, run, () => now)
    await trackCronTask(env.DB, 'source_refresh', now, run, () => now)
    expect(run).toHaveBeenCalledOnce()
    const next = now + CRON_PERIOD_MS
    await trackCronTask(env.DB, 'source_refresh', next, async () => ({ status: 'failed', errorCode: 'REMOTE_TIMEOUT' }), () => next + 1)
    expect((await readCronTasks(env.DB, next + CRON_STALE_MS + 1))[0]).toMatchObject({
      status: 'failed', consecutiveFailures: 2, missed: true, errorCode: 'REMOTE_TIMEOUT', finishedAt: next + 1,
    })
    await trackCronTask(env.DB, 'source_refresh', next + CRON_PERIOD_MS, async () => ({ status: 'idle' }), () => next + CRON_PERIOD_MS)
    expect((await readCronTasks(env.DB, next + CRON_PERIOD_MS))[0]).toMatchObject({
      status: 'idle', consecutiveFailures: 0, lastSuccessAt: next + CRON_PERIOD_MS, missed: false, errorCode: null,
    })
  })

  it('aggregates durable sources and pending items, with no row details in the response', async () => {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO sources(id,name,type,enabled,encrypted_url,encrypted_headers,
        refresh_interval_minutes,warnings,last_success_at,created_at,updated_at)
        VALUES ('src_101','private-feed','remote',1,'{}','{}',60,'[]',?,?,?),
               ('src_102','unseen-feed','remote',1,'{}','{}',60,'[]',NULL,?,?)`)
        .bind(...Array.from({ length: 5 }, () => new Date(now - 3 * 3_600_000).toISOString())),
      env.DB.prepare(`INSERT INTO catalog_refresh_jobs (id,trigger,status,created_at,lease_until)
        VALUES('internal-job-id','manual','queued','2026-07-25','2026-07-26')`),
      env.DB.prepare(`INSERT INTO catalog_refresh_items(job_id,source_id,name,in_scope,outcome)
        VALUES('internal-job-id','src_101','private-feed',1,NULL),
             ('internal-job-id','src_102','unseen-feed',0,NULL)`),
    ])
    const summary = await readReadiness(env, now)
    expect(summary).toMatchObject({
      status: 'degraded', cron: { status: 'unknown', missed: null },
      sources: { status: 'stale', overdueSourceCount: 2, staleSourceCount: 2, oldestSuccessAgeSeconds: 10800 },
      queue: { status: 'ok', pendingCount: 1 }, mail: { configured: false },
    })
    const response = await app.request(`${TEST_ORIGIN}/api/readiness`, {}, env)
    expect(response.status).toBe(503)
    expect(await response.text()).not.toMatch(/private-feed|unseen-feed|internal-job-id/)
    expect(await (await app.request(`${TEST_ORIGIN}/api/health`, {}, env)).json()).toEqual({
      ok: true, version: 'dev', commit: 'dev', deployedAt: null,
    })
    await env.DB.prepare("DELETE FROM system_settings WHERE key='catalog_d1_ready'").run()
    expect((await readReadiness(env, now)).sources).toMatchObject({ status: 'unknown', overdueSourceCount: null })
  })
})

describe('Readiness alerts', () => {
  it('requires sustained backlog, claims once and sends one recovery', async () => {
    const send = vi.fn(async () => true)
    const observe = (bad: boolean, at: number) => checkReadinessAlert(env.DB, 'queue', bad, at, send, 2 * CRON_PERIOD_MS)
    await observe(true, now)
    await observe(true, now + CRON_PERIOD_MS)
    expect(send).not.toHaveBeenCalled()
    await Promise.all([observe(true, now + 2 * CRON_PERIOD_MS), observe(true, now + 2 * CRON_PERIOD_MS)])
    await observe(true, now + 3 * CRON_PERIOD_MS)
    await observe(false, now + 4 * CRON_PERIOD_MS)
    await observe(false, now + 5 * CRON_PERIOD_MS)
    expect(send.mock.calls).toEqual([['queue', true], ['queue', false]])
  })

  it('backs off after failure and stops after three attempts per episode', async () => {
    const send = vi.fn(async () => false)
    const observe = (bad: boolean, intervals: number) =>
      checkReadinessAlert(env.DB, 'sources', bad, now + intervals * CRON_PERIOD_MS, send)
    for (const interval of [0, 0.5, 1, 2, 3, 5, 10, 100]) await observe(true, interval)
    expect(send).toHaveBeenCalledTimes(3)
    await observe(false, 101)
    expect(send).toHaveBeenCalledTimes(3)
    await observe(true, 102)
    expect(send).toHaveBeenCalledTimes(4)
  })
})
