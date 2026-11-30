import { createExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import planSql from '../../../migrations/0031_plan_schema.sql?raw'
import refreshSql from '../../../migrations/0046_catalog_refresh_jobs.sql?raw'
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
  await env.DB.batch([...splitSqlStatements(planSql), ...splitSqlStatements(refreshSql)].map(sql => env.DB.prepare(sql)))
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
        expect.objectContaining({ id: 'notifications', state: 'disabled' }),
      ]),
      attentionItems: { sourceFailures: 0, expiringPlans: 0 },
      subscriptionAccess: { availability: 'no_data' },
    })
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
