import { createFixtureAccount } from './helpers'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readCatalog } from '../../../worker/catalog/repository'
import { decryptText, readCryptoMaterial } from '../../../worker/platform/crypto'
import {
  jsonRequest,
  login,
  enableD1Modules,
  resetData,
  setupAdmin,
  TEST_ORIGIN,
  withCookie,
} from './helpers'

const ssLine = (name: string, password = 'password', host = 'ss.example.com') =>
  `ss://${btoa(`aes-128-gcm:${password}`)}@${host}:8388#${encodeURIComponent(name)}`

async function createUserCookie(_adminCookie: string): Promise<string> {
  await createFixtureAccount('catalog-user', 'catalog user password')
  return login('catalog-user', 'catalog user password')
}

beforeEach(async () => {
  await resetData()
  await enableD1Modules()
  await env.DB.prepare('DELETE FROM catalog_sync_runs').run()
  await setupAdmin()
})

afterEach(() => vi.unstubAllGlobals())

describe('administrator Catalog APIs', () => {
  it('requires an administrator for every Catalog endpoint', async () => {
    const cases = [
      ['GET', '/api/admin/catalog'],
      ['POST', '/api/admin/catalog/preview'],
      ['POST', '/api/admin/catalog/sources'],
      ['PUT', '/api/admin/catalog/sources/src_1'],
      ['DELETE', '/api/admin/catalog/sources/src_1'],
      ['POST', '/api/admin/catalog/sources/src_1/refresh'],
      ['POST', '/api/admin/catalog/sources/src_1/preview-diff'],
      ['POST', '/api/admin/catalog/sources/src_1/confirm-sync'],
      ['POST', '/api/admin/catalog/sources/src_1/cancel-sync'],
      ['GET', '/api/admin/catalog/sources/src_1/sync-runs'],
      ['GET', '/api/admin/catalog/sources/src_1/nodes'],
      ['POST', '/api/admin/catalog/nodes'],
      ['POST', '/api/admin/catalog/nodes/node_1/details'],
      ['POST', '/api/admin/catalog/nodes/node_1/test-output'],
      ['PATCH', '/api/admin/catalog/nodes/node_1'],
    ] as const
    for (const [method, path] of cases) {
      const init = method === 'GET' ? { method } : jsonRequest({}, { method })
      expect((await exports.default.fetch(`${TEST_ORIGIN}${path}`, init)).status).toBe(401)
    }

    const adminCookie = await login()
    const userCookie = await createUserCookie(adminCookie)
    expect((await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog`, withCookie(userCookie))).status).toBe(403)
    expect((await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog/sources/src_1/nodes`, withCookie(userCookie))).status).toBe(403)
  })

  it('previews content without writing KV', async () => {
    const cookie = await login()
    const content = `ss://${btoa('aes-128-gcm:password')}@ss.example.com:8388/?plugin=obfs-local%3Bobfs-password%3Dplugin-secret#Preview`
    const response = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/preview`,
      jsonRequest({ content }, withCookie(cookie)),
    )
    expect(response.status).toBe(200)
    const body = await response.json() as { format: string; nodes: Array<Record<string, unknown>> }
    expect(JSON.stringify(body)).not.toContain('plugin-secret')
    expect(body.format).toBe('uri-list')
    expect(body.nodes).toHaveLength(1)
    expect(body.nodes[0]).not.toHaveProperty('credentials')
    expect(body.nodes[0]).not.toHaveProperty('raw')
    expect(body.nodes[0]).not.toHaveProperty('plugin')
    expect(await env.DATA.get('state:catalog')).toBeNull()
    const sources = await env.DB.prepare('SELECT COUNT(*) AS count FROM sources').first<{ count: number }>()
    expect(sources?.count).toBe(0)
  })

  it('creates manual and remote sources without returning secrets', async () => {
    const cookie = await login()
    const manual = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources`,
      jsonRequest({ type: 'manual', name: 'Manual', content: ssLine('Manual') }, withCookie(cookie)),
    )
    expect(manual.status).toBe(201)

    vi.stubGlobal('fetch', async () => new Response(ssLine('Remote')))
    const remoteUrl = 'https://feed.example.com/source?token=url-secret'
    const remote = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources`,
      jsonRequest({
        type: 'remote',
        name: 'Remote',
        url: remoteUrl,
        headers: { Authorization: 'header-secret' },
        refreshIntervalMinutes: 15,
      }, withCookie(cookie)),
    )
    expect(remote.status).toBe(201)
    const responseText = await remote.text()
    expect(responseText).not.toContain(remoteUrl)
    expect(responseText).not.toContain('url-secret')
    expect(responseText).not.toContain('header-secret')
    expect(responseText).not.toContain('encryptedUrl')

    const catalog = await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog`, withCookie(cookie))
    const catalogText = await catalog.text()
    expect(catalogText).not.toContain('password')
    expect(catalogText).not.toContain('rawVariants')
    expect(JSON.parse(catalogText).sources).toHaveLength(2)
  })

  it('updates remote URL, headers, and refresh interval without exposing secrets', async () => {
    const cookie = await login()
    vi.stubGlobal('fetch', async () => new Response(ssLine('Remote')))
    const created = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources`,
      jsonRequest({
        type: 'remote',
        name: 'Remote',
        url: 'https://old-feed.example.com/source',
        headers: { Authorization: 'old-secret' },
        refreshIntervalMinutes: 15,
      }, withCookie(cookie)),
    )
    const sourceId = (await created.json() as { source: { id: string } }).source.id
    const url = 'https://new-feed.example.net/source?token=url-secret'
    const response = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources/${sourceId}`,
      jsonRequest({ url, headers: { Authorization: 'header-secret' }, refreshIntervalMinutes: 30 }, { ...withCookie(cookie), method: 'PUT' }),
    )
    expect(response.status).toBe(200)
    const responseText = await response.text()
    expect(responseText).not.toContain(url)
    expect(responseText).not.toContain('url-secret')
    expect(responseText).not.toContain('header-secret')
    expect(JSON.parse(responseText).source.refreshIntervalMinutes).toBe(30)

    const source = (await readCatalog(env)).sources.find(({ id }) => id === sourceId)!
    const material = await readCryptoMaterial(env.DATA)
    await expect(decryptText(source.encryptedUrl!, material.encryptionKey)).resolves.toBe(url)
    await expect(decryptText(source.encryptedHeaders!, material.encryptionKey)).resolves.toBe(JSON.stringify({ Authorization: 'header-secret' }))
  })

  it('refreshes and deletes a source with deterministic associations', async () => {
    const cookie = await login()
    const shared = ssLine('Shared')
    const orphan = ssLine('Orphan', 'orphan-password', 'orphan.example.com')
    const first = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources`,
      jsonRequest({ type: 'manual', name: 'First', content: `${shared}\n${orphan}` }, withCookie(cookie)),
    )
    const firstId = (await first.json() as { source: { id: string } }).source.id
    const second = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources`,
      jsonRequest({ type: 'file', name: 'Second', content: shared }, withCookie(cookie)),
    )
    const secondId = (await second.json() as { source: { id: string } }).source.id

    const replaced = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources/${firstId}`,
      jsonRequest({ content: shared }, { ...withCookie(cookie), method: 'PUT' }),
    )
    expect(replaced.status).toBe(200)
    let catalog = await (await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog`, withCookie(cookie))).json() as { nodes: Array<{ sourceIds: string[] }> }
    expect(catalog.nodes.map(({ sourceIds }) => sourceIds)).toEqual([[firstId], [secondId]])

    expect((await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources/${firstId}`,
      jsonRequest({}, { ...withCookie(cookie), method: 'DELETE' }),
    )).status).toBe(204)
    catalog = await (await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog`, withCookie(cookie))).json() as { nodes: Array<{ sourceIds: string[] }> }
    expect(catalog.nodes[0].sourceIds).toEqual([secondId])

    expect((await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources/${secondId}`,
      jsonRequest({}, { ...withCookie(cookie), method: 'DELETE' }),
    )).status).toBe(204)
    catalog = await (await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog`, withCookie(cookie))).json() as { nodes: Array<{ sourceIds: string[] }> }
    expect(catalog.nodes).toEqual([])
  })

  it('updates node name, enabled, retained, and order fields', async () => {
    const cookie = await login()
    await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources`,
      jsonRequest({ type: 'manual', name: 'Nodes', content: ssLine('Before') }, withCookie(cookie)),
    )
    const before = await (await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog`, withCookie(cookie))).json() as { nodes: Array<{ id: string }> }
    const response = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/nodes/${before.nodes[0].id}`,
      jsonRequest({ displayName: 'After', enabled: false, retained: true, order: 9 }, { ...withCookie(cookie), method: 'PATCH' }),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ node: { displayName: 'After', enabled: false, retained: true, order: 9 } })
  })

  it('saves Catalog edits independently of subscription compilation', async () => {
    const cookie = await login()
    await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources`,
      jsonRequest({ type: 'manual', name: 'Broken delivery', content: ssLine('Before') }, withCookie(cookie)),
    )
    const catalog = await (await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog`, withCookie(cookie))).json() as { nodes: Array<{ id: string }> }

    // A corrupt delivery snapshot must never be read during a Catalog write.
    await env.DB.prepare(
      `INSERT INTO system_settings (key, value, updated_at) VALUES ('delivery_revision', '"bad"', '2020-01-01T00:00:00.000Z')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run()
    const response = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/nodes/${catalog.nodes[0].id}`,
      jsonRequest({ displayName: 'After compile failure' }, { ...withCookie(cookie), method: 'PATCH' }),
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      node: { displayName: 'After compile failure' },
    })
    const latest = await (await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog`, withCookie(cookie))).json() as { nodes: Array<{ displayName: string }> }
    expect(latest.nodes[0].displayName).toBe('After compile failure')
  })

  it('creates, updates, removes and refreshes sources without compiling subscriptions', async () => {
    const cookie = await login()
    await env.DB.prepare(
      `INSERT INTO system_settings (key, value, updated_at) VALUES ('delivery_revision', '"bad"', '2020-01-01T00:00:00.000Z')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run()

    const created = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources`,
      jsonRequest({ type: 'manual', name: 'Compile warning', content: ssLine('Warning') }, withCookie(cookie)),
    )
    expect(created.status).toBe(201)
    const createdBody = await created.json() as { source: { id: string }; warning?: string }
    expect(createdBody.warning).toBeUndefined()

    const updated = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources/${createdBody.source.id}`,
      jsonRequest({ name: 'Updated with warning' }, { ...withCookie(cookie), method: 'PUT' }),
    )
    expect(updated.status).toBe(200)
    expect((await updated.json() as { warning?: string }).warning).toBeUndefined()

    const deleted = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources/${createdBody.source.id}`,
      jsonRequest({}, { ...withCookie(cookie), method: 'DELETE' }),
    )
    expect(deleted.status).toBe(204)
    expect(deleted.headers.get('x-catalog-recompile')).toBeNull()

    vi.stubGlobal('fetch', async () => new Response(ssLine('Remote warning')))
    const remote = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources`,
      jsonRequest({
        type: 'remote',
        name: 'Remote warning',
        url: 'https://feed.example.com/source',
        headers: {},
        refreshIntervalMinutes: 15,
      }, withCookie(cookie)),
    )
    const remoteBody = await remote.json() as { source: { id: string }; warning?: string }
    expect(remoteBody.warning).toBeUndefined()
    const refreshed = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources/${remoteBody.source.id}/refresh`,
      jsonRequest({}, withCookie(cookie)),
    )
    expect(refreshed.status).toBe(200)
    expect((await refreshed.json() as { warning?: string }).warning).toBeUndefined()
  })



  it('applies direct refresh and retains the exact nodes on upstream failure or timeout', async () => {
    const cookie = await login()
    const request = (path: string, body: object = {}) =>
      exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog${path}`, jsonRequest(body, withCookie(cookie)))
    const created = await request('/sources', {
      type: 'remote', name: 'Remote', url: 'https://feed.example.com/config', refreshIntervalMinutes: 15,
    })
    expect(created.status).toBe(201)
    const { source: { id } } = await created.json<{ source: { id: string } }>()
    const refresh = () => request(`/sources/${id}/refresh`)
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    fetcher.mockImplementationOnce(async () => new Response(ssLine('Original')))
    expect(await (await refresh()).json()).toMatchObject({
      success: true, changes: { added: 1, updated: 0, removed: 0 }, filtered: 0,
      durationMs: expect.any(Number), lastSuccessAt: expect.any(String),
    })
    fetcher.mockImplementationOnce(async () => new Response(ssLine('Updated')))
    const updated = await refresh()
    expect(updated.status).toBe(200)
    const result = await updated.json()
    expect(result).toMatchObject({
      success: true, changes: { added: 0, updated: 1, removed: 0 }, filtered: 0,
      durationMs: expect.any(Number), lastSuccessAt: expect.any(String),
    })
    const good = await readCatalog(env)
    expect(good.nodes.map(node => node.displayName)).toEqual(['Updated'])
    expect(result).toHaveProperty('lastSuccessAt', good.sources[0].lastSuccessAt)

    fetcher.mockImplementationOnce(async () => new Response(null, { status: 503 }))
    fetcher.mockImplementationOnce(async () => { throw new DOMException('upstream request timed out', 'AbortError') })
    for (const code of ['REMOTE_HTTP_ERROR', 'REMOTE_TIMEOUT']) {
      const failed = await refresh()
      expect(failed.status).toBe(200)
      const result = await failed.json()
      expect(result).toMatchObject({ success: false, source: { lastErrorCode: code } })
      for (const field of ['changes', 'filtered', 'durationMs', 'lastSuccessAt']) expect(result).not.toHaveProperty(field)
      const after = await readCatalog(env)
      expect(after.nodes).toEqual(good.nodes)
      expect(after.sources[0].encryptedContent).toEqual(good.sources[0].encryptedContent)
      expect(after.sources[0].lastSuccessAt).toBe(good.sources[0].lastSuccessAt)
    }
    expect(fetcher).toHaveBeenCalledTimes(4)
  })

  it('previews only current saved nodes with no upstream requests or connection secrets', async () => {
    const cookie = await login()
    const request = (path: string, init?: RequestInit) =>
      exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog${path}`, withCookie(cookie, init))
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)
    const created = await request('/sources', jsonRequest({
      type: 'remote', name: 'Preview feed', url: 'https://feed.example.com/config?secret=feed-token',
      headers: { Authorization: 'private-header' }, refreshIntervalMinutes: 15,
    }))
    expect(created.status).toBe(201)
    const { source: { id } } = await created.json<{ source: { id: string } }>()
    const path = `/sources/${id}/nodes`
    expect(await (await request(path)).json()).toEqual({ nodes: [], emptyReason: 'never-synced' })
    expect(fetcher).not.toHaveBeenCalled()

    const live = ssLine('东京 01', 'preview-password', 'tokyo.example.com')
    const stale = ssLine('香港 01', 'stale-password', 'hk.example.com')
    await request('/sources', jsonRequest({ type: 'manual', name: 'Unrelated', content: ssLine('Unrelated') }))
    for (const content of [`${live}\n${stale}`, live]) {
      fetcher.mockImplementationOnce(async () => new Response(content))
      const refreshed = await (await request(`/sources/${id}/refresh`, jsonRequest({}))).json()
      expect(refreshed, JSON.stringify(refreshed)).toMatchObject({ success: true })
    }
    expect((await readCatalog(env)).nodes.find(node => node.displayName === '香港 01')?.missingSince).toBeDefined()
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }))
    expect(await (await request(`/sources/${id}/refresh`, jsonRequest({}))).json()).toMatchObject({ success: false })
    const before = await readCatalog(env)
    const preview = await request(path)
    expect(preview.status).toBe(200)
    expect(preview.headers.get('Cache-Control')).toBe('no-store')
    expect(await preview.json()).toEqual({
      nodes: [{ displayName: '东京 01', server: 'tokyo.example.com', port: 8388, protocol: 'shadowsocks', regionLabel: 'jp' }],
      emptyReason: null,
    })
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(await readCatalog(env)).toEqual(before)
    expect((await request('/sources/src_2/nodes')).status).toBe(404)
  })

  it('previews without applying, confirms the captured response once, and rejects stale previews', async () => {
    const cookie = await login()
    const node = ssLine('Newest')
    const fetcher = vi.fn(async () => new Response(`${node}\n${node}\nss://invalid`, { headers: { ETag: '"test-feed"' } }))
    vi.stubGlobal('fetch', fetcher)
    const request = (path: string, body: object = {}, method = 'POST') =>
      exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog${path}`, jsonRequest(body, { ...withCookie(cookie), method }))
    const created = await request('/sources', { type: 'remote', name: 'Remote', url: 'https://feed.example.com/config', refreshIntervalMinutes: 15, formatOverride: 'uri-list' })
    expect(created.status).toBe(201)
    expect(fetcher).not.toHaveBeenCalled()
    const before = await readCatalog(env)
    const first = await (await request('/sources/src_1/preview-diff')).json<{ id: string; diff: object }>()
    expect(first.diff).toMatchObject({ added: 1, updated: 0, missing: 0, duplicates: 1, parseFailed: 1 })
    expect(await readCatalog(env)).toEqual(before)

    expect((await request('/sources/src_1', { name: 'Changed' }, 'PUT')).status).toBe(200)
    expect((await request('/sources/src_1/confirm-sync', { previewId: first.id })).status).toBe(409)
    const fresh = await (await request('/sources/src_1/preview-diff')).json<{ id: string }>()
    expect((await request('/sources/src_1/confirm-sync', { previewId: fresh.id })).status).toBe(200)
    expect(fetcher).toHaveBeenCalledTimes(2)
    const catalog = await readCatalog(env)
    expect(catalog.nodes[0]).toMatchObject({ displayName: 'Newest', sourceIds: ['src_1'] })
    expect(catalog.sources[0].sync).toMatchObject({ httpStatus: 200, consecutiveFailures: 0 })
    expect((await request('/sources/src_1/confirm-sync', { previewId: fresh.id })).status).toBe(409)
    const runs = await exports.default.fetch(`${TEST_ORIGIN}/api/admin/catalog/sources/src_1/sync-runs`, withCookie(cookie))
    expect(await runs.json()).toMatchObject({ runs: [{ status: 'success', details: { added: 1, duplicates: 1 } }] })
  })


  it('returns stable validation and remote error envelopes', async () => {
    const cookie = await login()
    const invalid = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/preview`,
      jsonRequest({ content: '' }, withCookie(cookie)),
    )
    expect(invalid.status).toBe(422)
    expect(await invalid.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } })

    const remoteUrl = 'http://127.0.0.1/private?token=secret'
    const blocked = await exports.default.fetch(
      `${TEST_ORIGIN}/api/admin/catalog/sources`,
      jsonRequest({ type: 'remote', name: 'Blocked', url: remoteUrl, headers: {}, refreshIntervalMinutes: 15 }, withCookie(cookie)),
    )
    expect(blocked.status).toBe(422)
    const text = await blocked.text()
    expect(text).toContain('REMOTE_URL_INVALID')
    expect(text).not.toContain(remoteUrl)
    expect(text).not.toContain('secret')
  })
})
