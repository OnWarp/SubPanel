import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { parse } from 'yaml'
import schema from '../../../migrations/0031_plan_schema.sql?raw'
import schemaDown from '../../../migrations/down/0031_plan_schema.down.sql?raw'
import groups from '../../../migrations/0032_group_metadata.sql?raw'
import { readCatalog } from '../../../worker/catalog/repository'
import { putDomainRestrictionEnabled } from '../../../worker/domains/domain-service'
import { ACCOUNTS_D1_READY_KEY, CATALOG_D1_READY_KEY, markModuleReady } from '../../../worker/db/module-switch'
import { allowSubscriptionFetchBatch } from '../../../worker/delivery/public-rate-limit'
import { requireUnifiedSubscription, userSubscriptionPublicReady, userSubscriptionReady } from '../../../worker/delivery/user-access'
import { windowStartFor } from '../../../worker/accounts/rate-limit'
import { assignPlan, changeToken, createDefinition } from '../../../worker/plans/service'
import { hashToken } from '../../../worker/platform/crypto'
import { ApiError } from '../../../worker/platform/api-error'
import { installP5Schema, planFixtureReset, splitSqlStatements } from './d1'
import { createFixtureAccount, jsonRequest, login, setupContractedAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const actor = 'usr_1'
let cookie: string
let token = ''

const run = (sql: string) => db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))
const call = (path: string, init?: RequestInit) => exports.default.fetch(new URL(path, TEST_ORIGIN), init)
const admin = (path: string, body: unknown) => call(`/api/admin${path}`, withCookie(cookie, jsonRequest(body)))

const seedWindow = (bucket: string, subject: string, count: number) => {
  const window = windowStartFor(Math.floor(Date.now() / 1000), 60)
  return db.prepare('INSERT INTO rate_limits VALUES (?, ?, ?, ?, ?)')
    .bind(bucket, subject, window, count, window + 60).run()
}

beforeEach(async () => {
  await run(planFixtureReset(schemaDown))
  await setupContractedAdmin()
  await run(schema)
  await installP5Schema(db)
  const columns = await db.prepare('PRAGMA table_info(groups)').all<{ name: string }>()
  if (!columns.results.some(column => column.name === 'enabled')) await run(groups)
  const stamp = '1970-01-01T00:00:00.000Z'
  await markModuleReady(db, ACCOUNTS_D1_READY_KEY, stamp)
  await markModuleReady(db, CATALOG_D1_READY_KEY, stamp)
  await markModuleReady(db, userSubscriptionReady, stamp)
  await markModuleReady(db, userSubscriptionPublicReady, stamp)
  await putDomainRestrictionEnabled(db, false)
  await db.prepare('DELETE FROM domain_bindings').run()
  await db.prepare('DELETE FROM domains').run()
  await createFixtureAccount('member', 'a synthetic test password')
  cookie = await login()
  const credentials = btoa('aes-128-gcm:fixture')
  const lines = [0, 1, 2].map(index => `ss://${credentials}@node${index}.test:8388#Node-${index}`)
  const response = await admin('/catalog/sources', { name: 'Latency source', type: 'manual', content: lines.join('\n') })
  expect(response.status).toBe(201)
  const catalog = await readCatalog(env)
  expect(catalog.nodes).toHaveLength(3)
  const group = await admin('/catalog/groups', {
    name: 'All', sourceIds: [(await response.json<{ source: { id: string } }>()).source.id],
    includedNodeIds: [], excludedNodeIds: [], nodeOrder: [],
  })
  expect(group.status).toBe(201)
  const groupId = (await group.json<{ group: { id: string } }>()).group.id
  const plan = await createDefinition(db, {
    nodeGroupIds: [groupId], name: 'Latency plan', description: '', enabled: true, remark: null, durationSeconds: 30 * 86400,
  }, actor)
  const now = Date.now()
  await assignPlan(env, actor, plan.id, { durationMode: 'custom', startsAt: now - 1000, expiresAt: now + 30 * 86400_000 }, actor, now)
  token = (await changeToken(env, actor, null, actor, 'copy')).raw
})

it('serves a real token in one shot and honors the ETag contract', async () => {
  const first = await call(`/s/${token}/clash`, { headers: { 'user-agent': 'clash.meta/v1.19.0' } })
  expect(first.status).toBe(200)
  const etag = first.headers.get('etag')
  expect(etag).toMatch(/^".+"$/u)
  const body = parse(await first.text()) as { proxies: { name: string }[] }
  expect(body.proxies.map(node => node.name).sort()).toEqual(['Node-0', 'Node-1', 'Node-2'])
  const conditional = await call(`/s/${token}/clash`, { headers: { 'If-None-Match': etag! } })
  expect(conditional.status).toBe(304)
})

it('answers unknown tokens with a fast JSON 404, not a rate-limit error', async () => {
  const response = await call(`/s/${'A'.repeat(43)}/clash`)
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({ error: { code: 'SUBSCRIPTION_NOT_FOUND' } })
})

it('rate limits a scraping address through the batched middleware check', async () => {
  const address = '192.0.2.42'
  const bucket = 'unified_subscription_address'
  const subject = await hashToken(`${bucket}:${address}`)
  await seedWindow(bucket, subject, 240)
  const response = await call(`/s/${'B'.repeat(43)}/clash`, { headers: { 'CF-Connecting-IP': address } })
  expect(response.status).toBe(429)
  expect(response.headers.get('retry-after')).toBe('60')
  expect(await response.json()).toMatchObject({ error: { code: 'SUBSCRIPTION_RATE_LIMITED' } })
})

it('rate limits valid pulls through the shared global window once it is exhausted', async () => {
  await seedWindow('unified_subscription_global', 'all', 2400)
  const response = await call(`/s/${token}/clash`, { headers: { 'CF-Connecting-IP': '192.0.2.43' } })
  expect(response.status).toBe(429)
  expect(await response.json()).toMatchObject({ error: { code: 'SUBSCRIPTION_RATE_LIMITED' } })
})

const bucketCount = async (bucket: string, subject?: string) => {
  const window = windowStartFor(Math.floor(Date.now() / 1000), 60)
  const row = subject === undefined
    ? await db.prepare('SELECT count FROM rate_limits WHERE bucket=? AND window_start=? ORDER BY count DESC')
      .bind(bucket, window).first<{ count: number }>()
    : await db.prepare('SELECT count FROM rate_limits WHERE bucket=? AND subject=? AND window_start=?')
      .bind(bucket, subject, window).first<{ count: number }>()
  return row?.count ?? 0
}

it('N02: a source past its own limit is rejected without consuming the shared global window', async () => {
  const address = '192.0.2.50'
  const bucket = 'unified_subscription_address'
  const subject = await hashToken(`${bucket}:${address}`)
  await seedWindow(bucket, subject, 240)
  const blocked = await call(`/s/${token}/clash`, { headers: { 'CF-Connecting-IP': address } })
  expect(blocked.status).toBe(429)
  expect(await bucketCount('unified_subscription_global', 'all')).toBe(0)
  const other = await call(`/s/${token}/clash`, { headers: { 'CF-Connecting-IP': '192.0.2.51' } })
  expect(other.status).toBe(200)
  expect(await bucketCount('unified_subscription_global', 'all')).toBe(1)
})

it('N02: invalid credentials are billed to their own window, never the global download quota', async () => {
  const response = await call(`/s/${'D'.repeat(43)}/clash`, { headers: { 'CF-Connecting-IP': '192.0.2.52' } })
  expect(response.status).toBe(404)
  expect(await bucketCount('unified_subscription_global', 'all')).toBe(0)
  expect(await bucketCount('unified_subscription_invalid')).toBe(1)
  const valid = await call(`/s/${token}/clash`, { headers: { 'CF-Connecting-IP': '192.0.2.53' } })
  expect(valid.status).toBe(200)
  expect(await bucketCount('unified_subscription_global', 'all')).toBe(1)
  expect(await bucketCount('unified_subscription_invalid')).toBe(1)
})

it('rate limits an over-fetched token even when address and global windows are fine', async () => {
  const digest = await hashToken(token)
  const bucket = 'unified_subscription_subscription'
  const subject = await hashToken(`${bucket}:token:${digest}`)
  await seedWindow(bucket, subject, 120)
  const response = await call(`/s/${token}/clash`, { headers: { 'CF-Connecting-IP': '192.0.2.44' } })
  expect(response.status).toBe(429)
  expect(await response.json()).toMatchObject({ error: { code: 'SUBSCRIPTION_RATE_LIMITED' } })
})

it('keeps the per-user subscription window enforced inside the render path', async () => {
  const bucket = 'unified_subscription_subscription'
  const subject = await hashToken(`${bucket}:user:${actor}`)
  await seedWindow(bucket, subject, 120)
  const response = await call(`/s/${token}/clash`, { headers: { 'CF-Connecting-IP': '192.0.2.45' } })
  expect(response.status).toBe(429)
  expect(await response.json()).toMatchObject({ error: { code: 'SUBSCRIPTION_RATE_LIMITED' } })
})

it('admits exactly the configured number of concurrent batched checks', async () => {
  const results = await Promise.all(Array.from({ length: 100 }, () =>
    allowSubscriptionFetchBatch(db, [{ scope: 'global', subject: 'all', override: 90 }], 'unified_subscription')))
  expect(results.flat().filter(Boolean)).toHaveLength(90)
})

it('preserves readiness gate semantics while reading flags concurrently', async () => {
  await expect(requireUnifiedSubscription(db, true)).resolves.toBeUndefined()
  await db.prepare('DELETE FROM system_settings WHERE key=?').bind(userSubscriptionPublicReady).run()
  await expect(requireUnifiedSubscription(db, true)).rejects.toMatchObject({ status: 404, code: 'SUBSCRIPTION_NOT_FOUND' })
  await expect(requireUnifiedSubscription(db, false)).resolves.toBeUndefined()
  await db.prepare('DELETE FROM system_settings WHERE key=?').bind(ACCOUNTS_D1_READY_KEY).run()
  await expect(requireUnifiedSubscription(db, false)).rejects.toMatchObject({ status: 503, code: 'UNIFIED_SUBSCRIPTION_UNAVAILABLE' })
  await expect(requireUnifiedSubscription(db, true)).rejects.toBeInstanceOf(ApiError)
})
