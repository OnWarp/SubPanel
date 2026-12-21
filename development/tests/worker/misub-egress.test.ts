import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from '../../../worker/app.js'
import { createSource } from '../../../worker/catalog/import-service.js'
import { readCatalog, writeCatalog } from '../../../worker/catalog/repository.js'
import { groupIdSchema, nodeIdSchema, type Group, type Node } from '../../../worker/catalog/schema.js'
import { MISUB_EGRESS_OPS_PATH } from '../../../worker/operations/misub-egress.js'
import { createDeliveryFixturePlan, enableD1Modules, resetData, TEST_ORIGIN } from './helpers.js'

const secret = 'fixture-ops-secret-that-is-over-32-characters'
const muomiUrl = 'https://45.202.241.61/test-feed?fixture=synthetic'
const mitceUrl = 'https://mitce.io/test-feed?fixture=synthetic'
const initialPolicy = { EGRESS_POLICY_ENFORCE: env.EGRESS_POLICY_ENFORCE, REMOTE_FETCH_ORIGINS: env.REMOTE_FETCH_ORIGINS }

type OpsResult = { status: number; text: string; json: <T>() => T }

async function ops(body: unknown, supplied?: string, configured: string | null = secret): Promise<OpsResult> {
  const response = await app.request(TEST_ORIGIN + MISUB_EGRESS_OPS_PATH, {
    method: 'POST',
    headers: { origin: TEST_ORIGIN, 'content-type': 'application/json', ...(supplied && { 'x-ops-secret': supplied }) },
    body: JSON.stringify(body),
  }, { ...env, DB: env.DB, DATA: env.DATA, EGRESS_POLICY_ENFORCE: env.EGRESS_POLICY_ENFORCE,
    OPS_ONE_TIME_KEY: configured ?? undefined })
  const text = await response.text()
  return { status: response.status, text, json: <T>() => JSON.parse(text) as T }
}

async function all() {
  return ops({ action: 'status' }, secret)
}

const status = async () => (await all()).json<{
  sources: { id: string; name: string; enabled: boolean; egress: { mode: string; nodeId: string | null };
    nodeCount: number; lastSuccessAt: string | null; lastErrorCode: string | null; httpStatus: number | null }[]
  groups: { id: string; name: string; nodeCount: number }[]
  egressCandidates: { id: string; name: string; protocol: string; sourceIds: string[]; region: string | null }[]
  wuyangVisibleNodeCount: number
  totalNodes: number
}>()

const namedSource = (name: string, url: string, id: string) => createSource(env, {
  type: 'remote', name, url, refreshIntervalMinutes: 60, deferSync: true,
})

// Pins the ids the one-time endpoint targets (src_23 for Mitce, src_24 for
// muomi) so the fixtures match the production catalogue layout.
async function withIds(ids: string[]) {
  const base = await readCatalog(env)
  await writeCatalog(env, { ...base, nextSourceId: Number(ids[0].slice(4)) })
  for (const [index, name] of ['Mitce.io', 'muomi'].entries()) {
    await namedSource(name, index === 0 ? mitceUrl : muomiUrl, ids[index])
  }
  const catalog = await readCatalog(env)
  expect(catalog.sources.map(source => source.id)).toEqual(ids)
  return catalog
}

function node(id: string, overrides: Partial<Node> = {}): Node {
  const timestamp = '2026-01-01T00:00:00.000Z'
  return {
    id: nodeIdSchema.parse(id),
    protocol: 'socks5',
    displayName: 'Tokyo exit 01',
    server: 'secret-egress.example',
    port: 1080,
    credentials: { username: 'egress-user', password: 'egress-password' },
    extensions: {},
    fingerprint: `fp-${id}`,
    sourceIds: [],
    rawVariants: [],
    enabled: true,
    retained: true,
    order: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  }
}

// A retained, source-less node survives source deletion, which is what the
// production egress candidate looks like.
async function addNodes(nodes: Node[]) {
  const catalog = await readCatalog(env)
  await writeCatalog(env, { ...catalog, nextNodeId: Math.max(catalog.nextNodeId,
    ...nodes.map(item => Number(item.id.slice(5)) + 1)), nodes: [...catalog.nodes, ...nodes] })
}

async function addGroup(group: Group) {
  const catalog = await readCatalog(env)
  await writeCatalog(env, { ...catalog, nextGroupId: Number(group.id.slice(4)) + 1, groups: [...catalog.groups, group] })
}

function group(id: string, sourceRegions: { sourceId: string; regions: string[] }[]): Group {
  const timestamp = '2026-01-01T00:00:00.000Z'
  return {
    id: groupIdSchema.parse(id), name: `Region ${id}`, sourceIds: [], includedNodeIds: [], excludedNodeIds: [],
    nodeOrder: [], rules: { sourceRegions: sourceRegions as Group['rules'] extends undefined ? never : NonNullable<Group['rules']>['sourceRegions'] },
    createdAt: timestamp, updatedAt: timestamp,
  }
}

beforeEach(async () => {
  await resetData()
  await enableD1Modules()
  await createDeliveryFixturePlan([])
  Object.assign(env, { EGRESS_POLICY_ENFORCE: 'true',
    REMOTE_FETCH_ORIGINS: [new URL(muomiUrl).origin, new URL(mitceUrl).origin].join(',') })
})

afterEach(() => {
  Object.assign(env, initialPolicy)
  vi.unstubAllGlobals()
})

describe('MiSub egress ops', () => {
  it('hides the endpoint from requests with missing, mismatched or short secrets', async () => {
    await withIds(['src_23', 'src_24'])
    for (const [incoming, configured] of [[undefined, secret], [secret + 'wrong', secret],
      ['short', 'short'], [secret, null], [undefined, null]] as const) {
      const response = await ops({ action: 'status' }, incoming, configured)
      expect(response.status).toBe(404)
      expect(response.json()).toEqual({ error: { code: 'NOT_FOUND' } })
    }
  })

  it('rejects unknown actions and extra fields', async () => {
    await withIds(['src_23', 'src_24'])
    for (const body of [{ action: 'delete-source', sourceId: 'src_23' }, { action: 'status', sourceId: 'src_23' },
      { action: 'set-muomi-egress', nodeId: 'node_1', sourceId: 'src_24' }, { action: 'sync-muomi', force: true }]) {
      expect((await ops(body, secret)).status).toBe(400)
    }
  })

  it('reports sources, groups and egress candidates without URLs, servers or credentials', async () => {
    await withIds(['src_23', 'src_24'])
    await addNodes([
      node('node_1'),
      node('node_2', { protocol: 'http', displayName: 'Singapore exit', enabled: false }),
      node('node_3', { protocol: 'vmess', displayName: 'vmess node' }),
      node('node_4', { protocol: 'https', displayName: 'https://leak.example/sub' }),
    ])
    await addGroup(group('grp_9', [{ sourceId: 'src_23', regions: ['jp'] }, { sourceId: 'src_24', regions: ['sg'] }]))

    const response = await all()
    expect(response.status).toBe(200)
    for (const leaked of [muomiUrl, mitceUrl, '45.202.241.61', 'mitce.io', 'secret-egress.example',
      'egress-user', 'egress-password', secret, 'leak.example']) {
      expect(response.text).not.toContain(leaked)
    }
    const body = response.json<Awaited<ReturnType<typeof status>>>()
    expect(body.sources).toEqual([
      { id: 'src_23', name: 'Mitce.io', enabled: true, egress: { mode: 'direct', nodeId: null },
        nodeCount: 0, lastSuccessAt: null, lastErrorCode: null, httpStatus: null },
      { id: 'src_24', name: 'muomi', enabled: true, egress: { mode: 'direct', nodeId: null },
        nodeCount: 0, lastSuccessAt: null, lastErrorCode: null, httpStatus: null },
    ])
    expect(body.groups).toEqual([{ id: 'grp_9', name: 'Region grp_9', nodeCount: 0 }])
    // Only enabled http/https/socks5 nodes qualify; the disabled proxy and the
    // vmess node stay out, and a URL-shaped name is redacted.
    expect(body.egressCandidates).toEqual([
      { id: 'node_1', name: 'Tokyo exit 01', protocol: 'socks5', sourceIds: [], region: 'jp' },
      { id: 'node_4', name: '[redacted]', protocol: 'https', sourceIds: [], region: 'other' },
    ])
    expect(body.totalNodes).toBe(4)
    expect(body.wuyangVisibleNodeCount).toBe(0)
    for (const forbidden of ['server', 'port', 'credentials', 'rawVariants', 'encryptedUrl', 'fingerprint']) {
      expect(response.text).not.toContain(forbidden)
    }
  })

  it('deletes Mitce with its region rules, keeps other sources and is idempotent', async () => {
    await withIds(['src_23', 'src_24'])
    await addGroup(group('grp_2', [{ sourceId: 'src_23', regions: ['jp'] }, { sourceId: 'src_24', regions: ['us'] }]))
    await addGroup(group('grp_9', [{ sourceId: 'src_23', regions: ['sg'] }, { sourceId: 'src_23', regions: ['tw'] }]))

    const first = await ops({ action: 'delete-mitce' }, secret)
    expect(first.status).toBe(200)
    const body = first.json<{ alreadyAbsent: boolean; sources: { id: string }[]; totalNodes: number }>()
    expect(body.alreadyAbsent).toBe(false)
    expect(body.sources.map(source => source.id)).toEqual(['src_24'])

    const catalog = await readCatalog(env)
    expect(catalog.sources.map(source => source.id)).toEqual(['src_24'])
    expect(catalog.groups.find(item => item.id === 'grp_2')?.rules?.sourceRegions)
      .toEqual([{ sourceId: 'src_24', regions: ['us'] }])
    expect(catalog.groups.find(item => item.id === 'grp_9')?.rules?.sourceRegions).toBeUndefined()
    expect(JSON.stringify(catalog)).not.toContain('src_23')

    const replay = await ops({ action: 'delete-mitce' }, secret)
    expect(replay.status).toBe(200)
    expect(replay.json<{ alreadyAbsent: boolean; sources: { id: string }[] }>())
      .toMatchObject({ alreadyAbsent: true, sources: [{ id: 'src_24' }] })
    expect((await readCatalog(env)).sources.map(source => source.id)).toEqual(['src_24'])
  })

  it('refuses to delete a source whose name is not Mitce.io', async () => {
    await withIds(['src_23', 'src_24'])
    const catalog = await readCatalog(env)
    await writeCatalog(env, { ...catalog, sources: catalog.sources.map(source =>
      source.id === 'src_23' ? { ...source, name: 'Renamed provider' } : source) })

    const response = await ops({ action: 'delete-mitce' }, secret)
    expect(response.status).toBe(409)
    expect(response.json()).toEqual({ error: { code: 'MISUB_SOURCE_NAME_MISMATCH' } })
    expect((await readCatalog(env)).sources.map(source => source.id)).toEqual(['src_23', 'src_24'])
  })

  it('sets the muomi node egress, validating protocol and enabled state, and is idempotent', async () => {
    await withIds(['src_23', 'src_24'])
    await addNodes([node('node_1'), node('node_2', { enabled: false }), node('node_3', { protocol: 'vmess' })])

    for (const [nodeId, code] of [['node_2', 'EGRESS_NODE_DISABLED'], ['node_3', 'EGRESS_NODE_UNSUPPORTED'],
      ['node_9', 'EGRESS_NODE_NOT_FOUND']] as const) {
      const rejected = await ops({ action: 'set-muomi-egress', nodeId }, secret)
      expect(rejected.status).toBe(422)
      expect(rejected.json()).toEqual({ error: { code } })
    }

    for (const changed of [true, false]) {
      const response = await ops({ action: 'set-muomi-egress', nodeId: 'node_1' }, secret)
      expect(response.status).toBe(200)
      expect(response.json()).toMatchObject({ changed, sourceId: 'src_24',
        egress: { mode: 'node', nodeId: 'node_1' } })
      expect(response.text).not.toContain('secret-egress.example')
    }

    const catalog = await readCatalog(env)
    expect(catalog.sources.find(source => source.id === 'src_24')?.egress).toEqual({ mode: 'node', nodeId: 'node_1' })
    expect(catalog.sources.find(source => source.id === 'src_23')?.egress).toBeUndefined()
    expect((await status()).sources.find(source => source.id === 'src_24')?.egress)
      .toEqual({ mode: 'node', nodeId: 'node_1' })
  })

  it('refuses to set the muomi egress on a renamed source', async () => {
    await withIds(['src_23', 'src_24'])
    await addNodes([node('node_1')])
    const catalog = await readCatalog(env)
    await writeCatalog(env, { ...catalog, sources: catalog.sources.map(source =>
      source.id === 'src_24' ? { ...source, name: 'muomi-upstream' } : source) })

    const response = await ops({ action: 'set-muomi-egress', nodeId: 'node_1' }, secret)
    expect(response.status).toBe(409)
    expect((await readCatalog(env)).sources.find(source => source.id === 'src_24')?.egress).toBeUndefined()
  })

  it('classifies a failed muomi sync with 403 and keeps the node count', async () => {
    await withIds(['src_23', 'src_24'])
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response('trojan://synthetic@node.example:443#JP%2001'))
      .mockResolvedValueOnce(new Response('untrusted upstream details', { status: 403 }))
    vi.stubGlobal('fetch', fetcher)
    await addGroup(group('grp_2', [{ sourceId: 'src_24', regions: ['jp'] }]))

    const synced = await ops({ action: 'sync-muomi' }, secret)
    expect(synced.status).toBe(200)
    const body = synced.json<{ syncStatus: string; errorCode: string | null; httpStatus: number | null;
      sourceNodeCount: number; groups: { id: string; nodeCount: number }[]; totalNodes: number;
      wuyangVisibleNodeCount: number }>()
    expect(body).toMatchObject({ sourceId: 'src_24', syncStatus: 'success', errorCode: null, httpStatus: 200,
      sourceNodeCount: 1, totalNodes: 1 })
    expect(body.groups).toEqual([{ id: 'grp_2', name: 'Region grp_2', nodeCount: 1 }])

    const failed = await ops({ action: 'sync-muomi' }, secret)
    expect(failed.status).toBe(200)
    expect(failed.text).not.toContain(muomiUrl)
    expect(failed.text).not.toContain('untrusted upstream details')
    expect(failed.json()).toMatchObject({ syncStatus: 'failed', errorCode: 'REMOTE_HTTP_ERROR', httpStatus: 403,
      sourceNodeCount: 1, totalNodes: 1 })
    // One attempt per call: the endpoint never retries.
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('refuses to sync muomi when the source is disabled', async () => {
    await withIds(['src_23', 'src_24'])
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const catalog = await readCatalog(env)
    await writeCatalog(env, { ...catalog, sources: catalog.sources.map(source =>
      source.id === 'src_24' ? { ...source, enabled: false } : source) })

    const response = await ops({ action: 'sync-muomi' }, secret)
    expect(response.status).toBe(409)
    expect(response.json()).toEqual({ error: { code: 'CATALOG_SOURCE_DISABLED' } })
    expect(fetcher).not.toHaveBeenCalled()
  })
})
