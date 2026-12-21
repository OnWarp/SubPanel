import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../../worker/app.js'
import { createSource, refreshSource } from '../../../worker/catalog/import-service.js'
import { readCatalog, writeCatalog } from '../../../worker/catalog/repository.js'
import { groupIdSchema } from '../../../worker/catalog/schema.js'
import { installP5Schema } from './d1.js'
import { MISUB_OPS_PATH } from '../../../worker/operations/misub-migrate.js'
import { createDeliveryFixturePlan, enableD1Modules, resetData, TEST_ORIGIN } from './helpers.js'

const secret = 'fixture-ops-secret-that-is-over-32-characters'
const url = 'https://45.202.241.61/test-feed?fixture=synthetic'
const alternateUrl = 'https://45.202.241.61/alternate-test-feed'
const initialPolicy = { EGRESS_POLICY_ENFORCE: env.EGRESS_POLICY_ENFORCE, REMOTE_FETCH_ORIGINS: env.REMOTE_FETCH_ORIGINS }

function ops(body: unknown, supplied?: string, configured: string | null = secret) {
  return app.request(TEST_ORIGIN + MISUB_OPS_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(supplied && { 'x-ops-secret': supplied }) },
    body: JSON.stringify(body),
  }, { ...env, DB: env.DB, DATA: env.DATA, EGRESS_POLICY_ENFORCE: env.EGRESS_POLICY_ENFORCE,
    MISUB_MIGRATE_OPS_SECRET: configured ?? undefined })
}

beforeEach(async () => {
  await resetData()
  await enableD1Modules()
  await createDeliveryFixturePlan([])
  Object.assign(env, { EGRESS_POLICY_ENFORCE: 'true', REMOTE_FETCH_ORIGINS: new URL(url).origin })
})

afterEach(() => {
  Object.assign(env, initialPolicy)
  vi.unstubAllGlobals()
})

describe('MiSub migration ops', () => {
  it('hides the endpoint from requests with missing, mismatched or short secrets', async () => {
    for (const [incoming, configured] of [[undefined, secret], [secret + 'wrong', secret],
      ['short', 'short'], [secret, null]] as const) {
      expect((await ops({ action: 'status' }, incoming, configured)).status).toBe(404)
    }
  })

  it('creates once, syncs immediately, compares URLs and omits the URL from all responses', async () => {
    const fetcher = vi.fn(async () => new Response('trojan://synthetic@node.example:443#JP%2001'))
    vi.stubGlobal('fetch', fetcher)
    const add = { action: 'add-source', name: 'muomi', url, refreshIntervalMinutes: 60 }
    const created = await ops(add, secret)
    const raw = await created.text()
    expect(created.status).toBe(200)
    expect(raw).not.toContain(url)
    const { sourceId } = JSON.parse(raw)
    expect(JSON.parse(raw)).toMatchObject({ reused: false, syncStatus: 'success', nodeCount: 1, errorCode: null })

    for (const replayUrl of [url, alternateUrl]) {
      const replay = await ops({ ...add, url: replayUrl }, secret)
      const text = await replay.text()
      expect(text).not.toContain(replayUrl)
      expect(JSON.parse(text)).toMatchObject({ sourceId, reused: true })
    }
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect((await readCatalog(env)).sources).toHaveLength(1)

    for (const [candidate, same] of [[url, true], [alternateUrl, false]] as const) {
      const response = await ops({ action: 'compare-url', sourceId, url: candidate }, secret)
      expect(await response.json()).toEqual({ same })
    }
    const status = await (await ops({ action: 'status' }, secret)).text()
    expect(status).not.toContain(url)
    expect(JSON.parse(status).sources).toMatchObject([{ id: sourceId, nodeCount: 1 }])
  })

  it('records an upstream 403 and retains nodes when a subsequent sync fails', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response('trojan://synthetic@node.example:443#JP%2001'))
      .mockResolvedValueOnce(new Response('untrusted upstream details', { status: 403 }))
    vi.stubGlobal('fetch', fetcher)
    const created = await ops({ action: 'add-source', name: 'muomi', url }, secret)
    const { sourceId } = await created.json<{ sourceId: string }>()
    const failed = await ops({ action: 'sync', sourceId }, secret)
    expect(await failed.json()).toMatchObject({ sourceId, syncStatus: 'failed',
      httpStatus: 403, errorCode: 'REMOTE_HTTP_ERROR', nodeCount: 1 })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('reuses an existing URL under a different source name', async () => {
    const { source } = await createSource(env, { type: 'remote', name: 'Existing fixture', url,
      refreshIntervalMinutes: 60, deferSync: true })
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const result = await ops({ action: 'add-source', name: 'muomi', url }, secret)
    expect(await result.json()).toMatchObject({ sourceId: source.id, reused: true, syncStatus: 'not-synced' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('preserves active qianlink coverage while applying and reapplying regional rules', async () => {
    await installP5Schema(env.DB, { historical: true })
    const now = new Date().toISOString()
    const base = await readCatalog(env)
    await writeCatalog(env, { ...base, nextSourceId: 22 })
    const qianlink = await createSource(env, { type: 'remote', name: 'qianlink',
      url: 'https://sub.qianlink.link/test-feed', refreshIntervalMinutes: 60, deferSync: true })
    const nodes = (names: string[]) => new Response(names.map((name, i) =>
      `trojan://synthetic@node${i}.example:443#${encodeURIComponent(name)}`).join('\n'))
    const firstNames = ['SG 01', 'Tokyo 01', 'Hong Kong 01', 'Paris 01', 'Unlabelled 01', '套餐: 余额']
    await refreshSource(env, qianlink.source.id, { fetcher: async () => nodes(firstNames) })
    const state = await readCatalog(env)
    await writeCatalog(env, { ...state, nextGroupId: 10,
      groups: [1, 2, 3, 4, 5, 8, 9].map(number => ({
        id: groupIdSchema.parse(`grp_${number}`), name: `Fixture ${number}`,
        sourceIds: number === 9 ? [qianlink.source.id] : [],
        includedNodeIds: [], excludedNodeIds: [], nodeOrder: [], createdAt: now, updatedAt: now,
      })) })
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO users (id, username, role, enabled, password_algorithm, password_iterations,
        password_salt, password_hash, session_version, created_at, updated_at)
        VALUES ('usr_2', 'wuyang', 'user', 1, 'PBKDF2-SHA-256', 1, 'fixture', 'fixture', 0, ?, ?)`).bind(now, now),
      env.DB.prepare(`INSERT INTO plan_definitions (id, name, created_at, updated_at)
        VALUES ('plan_fixture', 'AI订阅', ?, ?)`).bind(now, now),
      env.DB.prepare("INSERT INTO plan_node_groups (plan_id, group_id) VALUES ('plan_fixture', 'grp_9')"),
      env.DB.prepare(`INSERT INTO user_plans (id, user_id, plan_id, starts_at, status, source, created_at, updated_at)
        VALUES ('instance_fixture', 'usr_2', 'plan_fixture', 0, 'active', 'admin', ?, ?)`).bind(now, now),
    ])
    const readStatus = async () => (await ops({ action: 'status' }, secret)).json<{
      wuyangNodeCount: number; recommendedGroupIds: string[]; groups: { id: string; nodeCount: number }[]
    }>()
    const apply = () => ops({ action: 'apply-classification' }, secret)
    const before = await readStatus()
    expect(before.wuyangNodeCount).toBe(6)
    expect((await apply()).status).toBe(409)
    const setGroups = { action: 'set-plan-groups', planId: 'plan_fixture', groupIds: before.recommendedGroupIds }
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await ops(setGroups, secret)).status).toBe(200)
      expect((await apply()).status).toBe(200)
    }
    const after = await readStatus()
    expect(after.wuyangNodeCount).toBe(5)
    expect(after.groups.filter(group => group.nodeCount)).toMatchObject(
      ['grp_2', 'grp_4', 'grp_5', 'grp_8', 'grp_9'].map(id => ({ id, nodeCount: 1 })))
    await refreshSource(env, qianlink.source.id, { fetcher: async () => nodes(['US 01', ...firstNames.slice(1)]) })
    expect((await readStatus()).groups.filter(group => group.id === 'grp_3' || group.id === 'grp_9'))
      .toMatchObject([{ id: 'grp_3', nodeCount: 1 }, { id: 'grp_9', nodeCount: 0 }])
  })

})
