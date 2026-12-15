import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCatalogGroup } from '../../../worker/catalog/admin-service'
import { createSource } from '../../../worker/catalog/import-service'
import { readCatalog } from '../../../worker/catalog/repository'
import { decodeSettingJson, getSetting, putSetting } from '../../../worker/db/settings-repository'
import { ACCOUNTS_D1_READY_KEY, markModuleReady } from '../../../worker/db/module-switch'
import { createToken } from '../../../worker/delivery/service'
import { randomToken } from '../../../worker/platform/crypto'
import { ONE_TIME_OPS_CONSUMED_KEY, ONE_TIME_OPS_HEADER } from '../../../worker/ops/one-time-add-source'
import planSchema from '../../../migrations/0031_plan_schema.sql?raw'
import siteSettingsSql from '../../../migrations/0051_site_settings.sql?raw'
import maintenanceSql from '../../../migrations/0055_site_maintenance.sql?raw'
import { listTables, splitSqlStatements } from './d1'
import { enableD1Modules, jsonRequest, resetData, setupAdmin, TEST_ORIGIN } from './helpers'

const OPS_KEY = 'test-one-time-ops-key'
const SOURCE_URL = 'https://sub.qianlink.link/PLACEHOLDER'
const OTHER_URL = 'https://sub.qianlink.link/PLACEHOLDER-OTHER'
const SOURCE_NAME = 'Ops placeholder source'
const previousKey = env.OPS_ONE_TIME_KEY

const ssLine = (name: string) =>
  `ss://${btoa('aes-128-gcm:password')}@ss.example.com:8388#${encodeURIComponent(name)}`

const fetchApi = (path: string, init: RequestInit = {}) => exports.default.fetch(`${TEST_ORIGIN}${path}`, init)

function opsRequest(body: unknown, key?: string) {
  return fetchApi('/api/ops/one-time-add-source', jsonRequest(body, {
    headers: key === undefined ? {} : { [ONE_TIME_OPS_HEADER]: key },
  }))
}

async function ensureFixtureTables() {
  const tables = await listTables()
  if (!tables.includes('subscription_tokens')) {
    await env.DB.batch(splitSqlStatements(planSchema).map((sql) => env.DB.prepare(sql)))
  }
  if (!tables.includes('site_settings')) {
    await env.DB.batch(splitSqlStatements(siteSettingsSql).map((sql) => env.DB.prepare(sql)))
  }
  const columns = await env.DB.prepare('PRAGMA table_info(site_settings)').all<{ name: string }>()
  if (!columns.results.some((column) => column.name === 'maintenance_enabled')) {
    await env.DB.batch(splitSqlStatements(maintenanceSql).map((sql) => env.DB.prepare(sql)))
  }
}

beforeEach(async () => {
  await resetData()
  await enableD1Modules()
  await ensureFixtureTables()
  await env.DB.prepare('DELETE FROM subscription_tokens WHERE user_id = ?').bind('usr_2').run()
  await env.DB.prepare('DELETE FROM users WHERE id = ?').bind('usr_2').run()
  await markModuleReady(env.DB, ACCOUNTS_D1_READY_KEY)
  await setupAdmin()
  await env.DB.prepare(`INSERT INTO users (id,username,role,enabled,password_algorithm,password_iterations,
    password_salt,password_hash,session_version,created_at,updated_at)
    SELECT ?,?,'user',1,password_algorithm,password_iterations,password_salt,password_hash,0,created_at,updated_at
    FROM users WHERE id='usr_1'`).bind('usr_2', 'usr_2').run()
  await env.DB.prepare('DELETE FROM system_settings WHERE key IN (?, ?)').bind(ONE_TIME_OPS_CONSUMED_KEY, 'domain_restriction_enabled').run()
  await env.DB.prepare('UPDATE site_settings SET maintenance_enabled = 0 WHERE id = ?').bind('default').run()
  Object.assign(env, { OPS_ONE_TIME_KEY: OPS_KEY })
})

afterEach(() => {
  Object.assign(env, { OPS_ONE_TIME_KEY: previousKey })
  vi.unstubAllGlobals()
})

async function createGroup() {
  const created = await createCatalogGroup(env, {
    name: 'Ops group',
    sourceIds: [],
    includedNodeIds: [],
    excludedNodeIds: [],
    nodeOrder: [],
  })
  if (!created.group) throw new Error('Group was not created')
  return created.group.id
}

function validBody(groupId: string) {
  return { name: SOURCE_NAME, url: SOURCE_URL, refreshIntervalMinutes: 15, groupId }
}

function stubFeed(status = 200) {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    calls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    return new Response(status === 200 ? ssLine('Ops node') : null, { status })
  })
  return calls
}

async function insertAggregateToken(raw = randomToken(), ciphertext?: string) {
  const { tokenHash, encryptedToken } = await createToken(env.DATA, raw)
  await env.DB.prepare(`INSERT INTO subscription_tokens (id,scope,user_id,token_digest,token_ciphertext,created_at)
    VALUES (?,'aggregate',?,?,?,?)`).bind(
    crypto.randomUUID(), 'usr_2', tokenHash, ciphertext ?? JSON.stringify(encryptedToken), new Date().toISOString(),
  ).run()
  return raw
}

describe('one-time ops add source', () => {
  it('returns the same 404 as an unmatched route when the key is missing, wrong, or unset, and when the marker exists', async () => {
    const groupId = await createGroup()
    const body = validBody(groupId)
    const unknown = await fetchApi('/api/ops/not-a-route', jsonRequest(body))
    const unknownBody = await unknown.json()

    const missingHeader = await opsRequest(body)
    expect(missingHeader.status).toBe(404)
    expect(await missingHeader.json()).toEqual(unknownBody)

    const wrongKey = await opsRequest(body, 'wrong-key')
    expect(wrongKey.status).toBe(404)
    expect(await wrongKey.json()).toEqual(unknownBody)

    Object.assign(env, { OPS_ONE_TIME_KEY: undefined })
    const unset = await opsRequest(body, OPS_KEY)
    expect(unset.status).toBe(404)
    expect(await unset.json()).toEqual(unknownBody)

    Object.assign(env, { OPS_ONE_TIME_KEY: '' })
    const emptyEnv = await opsRequest(body, OPS_KEY)
    expect(emptyEnv.status).toBe(404)
    expect(await emptyEnv.json()).toEqual(unknownBody)

    Object.assign(env, { OPS_ONE_TIME_KEY: OPS_KEY })
    await putSetting(env.DB, ONE_TIME_OPS_CONSUMED_KEY, '2026-07-23T00:00:00.000Z')
    const consumed = await opsRequest(body, OPS_KEY)
    expect(consumed.status).toBe(404)
    expect(await consumed.json()).toEqual(unknownBody)

    const withoutOrigin = await fetchApi('/api/ops/one-time-add-source', {
      method: 'POST', headers: { 'content-type': 'application/json', [ONE_TIME_OPS_HEADER]: OPS_KEY }, body: JSON.stringify(body),
    })
    const unknownWithoutOrigin = await fetchApi('/api/ops/not-a-route', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    })
    expect(withoutOrigin.status).toBe(unknownWithoutOrigin.status)
    expect(await withoutOrigin.json()).toEqual(await unknownWithoutOrigin.json())

    expect((await readCatalog(env)).sources).toHaveLength(0)
  })

  it('creates one remote source, binds the group, syncs only that source, and returns the aggregate path', async () => {
    const calls = stubFeed()
    const groupId = await createGroup()
    await createSource(env, {
      type: 'remote', name: 'Untouched source', url: OTHER_URL, headers: {}, refreshIntervalMinutes: 15, deferSync: true,
    })
    const raw = await insertAggregateToken()
    const response = await opsRequest(validBody(groupId), OPS_KEY)
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain(SOURCE_URL)
    expect(text).not.toContain('PLACEHOLDER')
    expect(text).not.toContain(OPS_KEY)
    const payload = JSON.parse(text) as {
      sourceId: string
      groupId: string
      subscriptionPath: string
      sync: { success: boolean; detectedFormat: string }
    }
    expect(payload.groupId).toBe(groupId)
    expect(payload.sourceId).toMatch(/^src_\d+$/)
    expect(payload.sync.success).toBe(true)
    expect(payload.sync.detectedFormat).toBe('uri-list')
    expect(payload.subscriptionPath).toBe(`/s/${raw}`)

    const catalog = await readCatalog(env)
    const created = catalog.sources.filter((source) => source.name === SOURCE_NAME)
    expect(created).toHaveLength(1)
    expect(created[0].id).toBe(payload.sourceId)
    expect(created[0].type).toBe('remote')
    const group = catalog.groups.find((item) => item.id === groupId)
    expect(group?.sourceIds).toEqual([payload.sourceId])
    expect(catalog.nodes.some((node) => node.sourceIds.includes(created[0].id))).toBe(true)
    expect(catalog.nodes.some((node) => node.sourceIds.includes(catalog.sources.find((source) => source.name === 'Untouched source')!.id))).toBe(false)
    expect(calls).toEqual([SOURCE_URL])
    const links = await env.DB.prepare('SELECT source_id FROM group_sources WHERE group_id = ? ORDER BY position').bind(groupId).all<{ source_id: string }>()
    expect(links.results.map((row) => row.source_id)).toEqual([payload.sourceId])
    expect(decodeSettingJson((await getSetting(env.DB, ONE_TIME_OPS_CONSUMED_KEY))!)).toMatch(/^\d{4}-\d{2}-\d{2}T/)

    const again = await opsRequest(validBody(groupId), OPS_KEY)
    expect(again.status).toBe(404)
    expect((await readCatalog(env)).sources.filter((source) => source.name === SOURCE_NAME)).toHaveLength(1)
  })

  it('reuses an existing same-name source after a sync failure and does not write the marker until sync succeeds', async () => {
    const calls = stubFeed(503)
    const groupId = await createGroup()
    const first = await opsRequest(validBody(groupId), OPS_KEY)
    expect(first.status).toBe(422)
    const failure = await first.json() as { error: { code: string; details: { sourceId: string } } }
    expect(failure.error.code).toBe('REMOTE_HTTP_ERROR')
    expect(failure.error.details.sourceId).toMatch(/^src_\d+$/)
    expect(await getSetting(env.DB, ONE_TIME_OPS_CONSUMED_KEY)).toBeNull()
    expect((await readCatalog(env)).sources.filter((source) => source.name === SOURCE_NAME)).toHaveLength(1)

    vi.unstubAllGlobals()
    stubFeed(200)
    const second = await opsRequest(validBody(groupId), OPS_KEY)
    expect(second.status).toBe(200)
    const payload = await second.json() as { sourceId: string; subscriptionPath: null; subscriptionPathNote: string }
    expect(payload.sourceId).toBe(failure.error.details.sourceId)
    expect(payload.subscriptionPath).toBeNull()
    expect(payload.subscriptionPathNote).toContain('未找到')
    const catalog = await readCatalog(env)
    expect(catalog.sources.filter((source) => source.name === SOURCE_NAME)).toHaveLength(1)
    expect(catalog.groups.find((group) => group.id === groupId)?.sourceIds).toEqual([payload.sourceId])
    expect(await getSetting(env.DB, ONE_TIME_OPS_CONSUMED_KEY)).not.toBeNull()
    expect(calls).toEqual([SOURCE_URL])
  })

  it('rejects unknown fields and still returns the path as null when the aggregate token cannot be decrypted', async () => {
    const groupId = await createGroup()
    const extra = await opsRequest({ ...validBody(groupId), note: 'nope' }, OPS_KEY)
    expect(extra.status).toBe(422)
    expect(await getSetting(env.DB, ONE_TIME_OPS_CONSUMED_KEY)).toBeNull()
    expect((await readCatalog(env)).sources).toHaveLength(0)

    stubFeed()
    await insertAggregateToken(randomToken(), JSON.stringify({
      version: 1, algorithm: 'AES-GCM', iv: 'aaaaaaaaaaaaaaaa', ciphertext: 'bbbbbbbbbbbbbbbbbbbbbb',
    }))
    const response = await opsRequest(validBody(groupId), OPS_KEY)
    expect(response.status).toBe(200)
    const payload = await response.json() as { subscriptionPath: null; subscriptionPathNote: string; sourceId: string }
    expect(payload.subscriptionPath).toBeNull()
    expect(payload.subscriptionPathNote).toContain('无法解密')
    expect(await getSetting(env.DB, ONE_TIME_OPS_CONSUMED_KEY)).not.toBeNull()
  })

  it('stays reachable when maintenance mode or the domain gate would block other API routes', async () => {
    stubFeed()
    const groupId = await createGroup()
    await env.DB.prepare('UPDATE site_settings SET maintenance_enabled = 1, maintenance_message = ? WHERE id = ?')
      .bind('维护中', 'default').run()
    const maintained = await fetchApi('/api/not-real', jsonRequest({}))
    expect(maintained.status).toBe(503)
    const duringMaintenance = await opsRequest(validBody(groupId), OPS_KEY)
    expect(duringMaintenance.status).toBe(200)

    await env.DB.prepare('DELETE FROM system_settings WHERE key = ?').bind(ONE_TIME_OPS_CONSUMED_KEY).run()
    await env.DB.prepare('UPDATE site_settings SET maintenance_enabled = 0 WHERE id = ?').bind('default').run()
    await putSetting(env.DB, 'domain_restriction_enabled', true)
    const denied = await fetchApi('/api/not-real')
    expect(denied.status).toBe(404)
    expect(await denied.json()).toMatchObject({ error: { code: 'DOMAIN_NOT_ALLOWED' } })
    const duringGate = await opsRequest({ ...validBody(groupId), name: 'Ops placeholder source two' }, OPS_KEY)
    expect(duringGate.status).toBe(200)
  })
})
