import { env } from 'cloudflare:workers'
import { CATALOG_D1_READY_KEY, deleteSettings } from '../../../worker/db/module-switch'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as repository from '../../../worker/catalog/repository'
import { CATALOG_KEY, MAX_NODES, readCatalog, writeCatalog } from '../../../worker/catalog/repository'
import {
  cancelSourceSync,
  createSource,
  previewSourceSync,
  refreshSource,
  replaceSourceContent,
  summarizeSources,
  updateSource,
} from '../../../worker/catalog/import-service'
import { decryptText, readCryptoMaterial } from '../../../worker/platform/crypto'
import { enableD1Modules, resetData } from './helpers'

const NOW = '2026-07-23T00:00:00.000Z'
const REFRESH_AT = '2026-07-23T01:00:00.000Z'

const ssLine = (name: string, password = 'password', host = 'ss.example.com') =>
  `ss://${btoa(`aes-128-gcm:${password}`)}@${host}:8388#${encodeURIComponent(name)}`

const vlessLine = (name: string, path: string) =>
  `vless://22222222-2222-4222-8222-222222222222@vless.example.com:443?encryption=none&security=tls&sni=vless.example.com&type=ws&host=cdn.example.com&path=${encodeURIComponent(path)}#${encodeURIComponent(name)}`

beforeEach(async () => {
  await resetData()
  await enableD1Modules()
})

describe('catalog import service', () => {
  it('does not initialize crypto material when an import is rejected', async () => {
    await expect(createSource(env, { type: 'manual', name: 'Invalid', content: 'not a supported import' }, { now: NOW }))
      .rejects.toThrow('UNSUPPORTED_IMPORT_FORMAT')
    expect(await env.DATA.get('system:crypto')).toBeNull()
  })

  it('enforces source name limits in the service layer', async () => {
    await expect(createSource(env, {
      type: 'manual',
      name: 'x'.repeat(129),
      content: ssLine('Valid content'),
    }, { now: NOW })).rejects.toThrow('CATALOG_SOURCE_INVALID')
  })

  it('encrypts manual and file content before writing the Catalog', async () => {
    for (const type of ['manual', 'file'] as const) {
      const content = ssLine(`${type} source`)
      const result = await createSource(env, { type, name: `${type} source`, content }, { now: NOW })
      const catalog = await readCatalog(env)
      const source = catalog.sources.find(({ id }) => id === result.source.id)!
      const material = await readCryptoMaterial(env.DATA)
      expect(source.encryptedContent).toBeDefined()
      await expect(decryptText(source.encryptedContent!, material.encryptionKey)).resolves.toBe(content)
      expect(source).not.toHaveProperty('content')
    }
  })

  it('encrypts remote URL and custom headers and never returns them in summaries', async () => {
    const url = 'https://feed.example.com/subscription?token=url-secret'
    const headers = { Authorization: 'header-secret' }
    const fetcher: typeof fetch = async () => new Response(ssLine('Remote SS'))
    const result = await createSource(env, {
      type: 'remote',
      name: 'Remote source',
      url,
      headers,
      refreshIntervalMinutes: 30,
    }, { now: NOW, fetcher })

    const catalog = await readCatalog(env)
    const source = catalog.sources[0]
    const material = await readCryptoMaterial(env.DATA)
    await expect(decryptText(source.encryptedUrl!, material.encryptionKey)).resolves.toBe(url)
    await expect(decryptText(source.encryptedHeaders!, material.encryptionKey)).resolves.toBe(JSON.stringify(headers))
    expect(JSON.stringify(result.source)).not.toContain(url)
    expect(JSON.stringify(result.source)).not.toContain('url-secret')
    expect(JSON.stringify(result.source)).not.toContain('header-secret')
  })

  it('still summarizes remote sources when crypto material is temporarily unavailable', async () => {
    await createSource(env, {
      type: 'remote',
      name: 'Remote source',
      url: 'https://feed.example.com/subscription',
      headers: {},
      refreshIntervalMinutes: 15,
    }, { now: NOW, fetcher: async () => new Response(ssLine('Remote SS')) })
    await env.DATA.delete('system:crypto')
    const catalog = await readCatalog(env)
    await expect(summarizeSources(env, catalog.sources))
      .resolves.toMatchObject([{ id: 'src_1', remoteHost: undefined }])
  })

  it('allows remote metadata edits without decrypting URL or headers', async () => {
    const created = await createSource(env, {
      type: 'remote',
      name: 'Remote source',
      url: 'https://feed.example.com/subscription',
      headers: {},
      refreshIntervalMinutes: 15,
    }, { now: NOW, fetcher: async () => new Response(ssLine('Remote SS')) })
    await env.DATA.delete('system:crypto')

    await expect(updateSource(env, created.source.id, { enabled: false }, { now: `${NOW.slice(0, 10)}T01:00:00.000Z` }))
      .resolves.toMatchObject({ success: true, source: { enabled: false, remoteHost: undefined } })
  })

  it('isolates identical identities and raw variants by source', async () => {
    await createSource(env, { type: 'manual', name: 'One', content: ssLine('One') }, { now: NOW })
    await createSource(env, { type: 'file', name: 'Two', content: ssLine('Two') }, { now: NOW })
    const catalog = await readCatalog(env)
    expect(catalog.nodes).toHaveLength(2)
    expect(catalog.nodes.map(({ sourceIds }) => sourceIds)).toEqual([['src_1'], ['src_2']])
    expect(catalog.nodes[0].sourceFingerprint).toBe(catalog.nodes[1].sourceFingerprint)
    expect(catalog.nodes.map(({ rawVariants }) => rawVariants.map(({ sourceId }) => sourceId))).toEqual([['src_1'], ['src_2']])
  })

  it('keeps separate nodes when authentication or transport differs', async () => {
    await createSource(env, {
      type: 'manual',
      name: 'Differences',
      content: [ssLine('Password one', 'one'), ssLine('Password two', 'two'), vlessLine('Path one', '/one'), vlessLine('Path two', '/two')].join('\n'),
    }, { now: NOW })
    expect((await readCatalog(env)).nodes).toHaveLength(4)
  })

  it('removes only the refreshed source association and deletes orphan nodes', async () => {
    const shared = ssLine('Shared')
    const orphan = ssLine('Orphan', 'orphan-password', 'orphan.example.com')
    const retained = ssLine('Retained', 'retained-password', 'retained.example.com')
    const first = await createSource(env, { type: 'manual', name: 'First', content: `${shared}\n${orphan}\n${retained}` }, { now: NOW })
    await createSource(env, { type: 'file', name: 'Second', content: shared }, { now: NOW })

    const before = await readCatalog(env)
    before.nodes.find(({ server }) => server === 'retained.example.com')!.retained = true
    await writeCatalog(env, before, '2026-07-23T00:30:00.000Z')

    await replaceSourceContent(env, first.source.id, shared, { now: '2026-07-23T01:00:00.000Z' })
    const catalog = await readCatalog(env)
    expect(catalog.nodes).toHaveLength(3)
    expect(catalog.nodes.filter(({ server }) => server === 'ss.example.com').map(({ sourceIds }) => sourceIds)).toEqual([['src_1'], ['src_2']])
    expect(catalog.nodes.find(({ server }) => server === 'retained.example.com')).toMatchObject({ sourceIds: [], rawVariants: [] })
  })

  it('preserves stable IDs and order across refreshes', async () => {
    const first = ssLine('First', 'first', 'first.example.com')
    const second = ssLine('Second', 'second', 'second.example.com')
    const created = await createSource(env, { type: 'manual', name: 'Stable', content: `${first}\n${second}` }, { now: NOW })
    const before = await readCatalog(env)
    const identities = new Map(before.nodes.map((node) => [node.server, { id: node.id, order: node.order }]))

    const third = ssLine('Third', 'third', 'third.example.com')
    await replaceSourceContent(env, created.source.id, `${second}\n${first}\n${third}`, { now: '2026-07-23T01:00:00.000Z' })
    const after = await readCatalog(env)
    expect(after.nodes.find(({ server }) => server === 'first.example.com')).toMatchObject(identities.get('first.example.com')!)
    expect(after.nodes.find(({ server }) => server === 'second.example.com')).toMatchObject(identities.get('second.example.com')!)
    expect(after.nodes.find(({ server }) => server === 'third.example.com')?.order).toBe(3)
  })

  it('preserves last-good content after fetch, parse, or zero-node failure', async () => {
    const initial: typeof fetch = async () => new Response(ssLine('Last good'))
    const created = await createSource(env, {
      type: 'remote',
      name: 'Last good',
      url: 'https://feed.example.com/source',
      headers: {},
      refreshIntervalMinutes: 15,
    }, { now: NOW, fetcher: initial })
    const before = await readCatalog(env)
    const sourceBefore = before.sources[0]
    expect(sourceBefore.keepOnFailure).toBe(true)
    const nodeIds = before.nodes.map(({ id }) => id)

    const failures: Array<typeof fetch> = [
      async () => { throw new Error('network failure') },
      async () => new Response('not a supported import'),
      async () => new Response(JSON.stringify([{ type: 'direct' }])),
    ]
    for (const [index, fetcher] of failures.entries()) {
      const result = await refreshSource(env, created.source.id, {
        now: `2026-07-23T0${index + 1}:00:00.000Z`,
        fetcher,
      })
      expect(result.success).toBe(false)
      const after = await readCatalog(env)
      expect(after.sources[0].encryptedContent).toEqual(sourceBefore.encryptedContent)
      expect(after.sources[0].lastSuccessAt).toBe(sourceBefore.lastSuccessAt)
      expect(after.nodes.map(({ id }) => id)).toEqual(nodeIds)
    }
  })

  function createRemoteSource(keepOnFailure: boolean, content = ssLine('Remote node')) {
    return createSource(env, {
      type: 'remote',
      name: 'Remote source',
      url: 'https://feed.example.com/source',
      refreshIntervalMinutes: 15,
      keepOnFailure,
    }, { now: NOW, fetcher: async () => new Response(content) })
  }

  function failRemoteRefresh(sourceId: string) {
    return refreshSource(env, sourceId, {
      now: REFRESH_AT,
      fetcher: async () => new Response(null, { status: 503 }),
    })
  }

  it.each(['D1', 'KV'])('returns and persists direct refresh counts in %s only on success', async (backend) => {
    if (backend === 'KV') await deleteSettings(env.DB, [CATALOG_D1_READY_KEY])
    const { source } = await createRemoteSource(true, [ssLine('Original'), ssLine('Old node', 'old')].join('\n'))
    const result = await refreshSource(env, source.id, {
      now: REFRESH_AT,
      fetcher: async () => new Response([
        ssLine('Renamed'), ssLine('Telegram', 'old'), ssLine('New node', 'new'),
      ].join('\n')),
    })
    const changes = { added: 1, updated: 1, removed: 1 }
    expect(result).toMatchObject({ success: true, changes, filtered: 2, durationMs: expect.any(Number), lastSuccessAt: REFRESH_AT })
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
    const lastRefresh = { ...changes, filtered: 2, durationMs: result.durationMs }
    expect(result.source.sync?.lastRefresh).toEqual(lastRefresh)
    const beforeFailure = await readCatalog(env)

    const failed = await refreshSource(env, source.id, {
      now: '2026-07-23T02:00:00.000Z', fetcher: async () => new Response(null, { status: 503 }),
    })
    expect(failed).toMatchObject({ success: false, source: { lastSuccessAt: REFRESH_AT, sync: { lastRefresh } } })
    for (const field of ['changes', 'filtered', 'durationMs', 'lastSuccessAt']) expect(failed).not.toHaveProperty(field)
    const afterFailure = await readCatalog(env)
    expect(afterFailure.nodes).toEqual(beforeFailure.nodes)
    await expect(summarizeSources(env, afterFailure.sources)).resolves.toMatchObject([
      { lastSuccessAt: REFRESH_AT, sync: { lastRefresh } },
    ])
  })

  it('immediately cleans filtered remote nodes, including retained and legacy nodes', async () => {
    const real = ssLine('日本东京 01', 'real')
    const information = ssLine('剩余流量：97.31 GB', 'traffic')
    const { source } = await createSource(env, {
      type: 'remote', name: 'Remote source', url: 'https://feed.example.com/source',
      refreshIntervalMinutes: 15, deferSync: true,
    }, { now: NOW })
    const before = await readCatalog(env)
    before.sources[0].inboundFilter = { enabled: false, keywords: [] }
    const fetcher = async () => new Response([
      real, information, ssLine('续费说明', 'renewal'), ssLine('美国洛杉矶 02', 'legacy'),
      ssLine('香港 IEPL 03', 'missing'),
    ].join('\n'))
    await writeCatalog(env, before, NOW)
    expect((await refreshSource(env, source.id, { now: NOW, fetcher })).success).toBe(true)

    const seeded = await readCatalog(env)
    delete seeded.sources[0].inboundFilter
    seeded.nodes.find(({ originalName }) => originalName === '剩余流量：97.31 GB')!.retained = true
    delete seeded.nodes.find(({ originalName }) => originalName === '美国洛杉矶 02')!.sourceFingerprint
    await writeCatalog(env, seeded, NOW)

    const syncOptions = {
      now: REFRESH_AT,
      fetcher: async () => new Response([real, information, ssLine('Telegram', 'legacy')].join('\n')),
    }
    const preview = await previewSourceSync(env, source.id, syncOptions)
    expect(preview.diff).toMatchObject({ added: 0, updated: 0, missing: 1, filtered: 4 })
    await expect(refreshSource(env, source.id, { now: REFRESH_AT, previewId: preview.id })).resolves.toMatchObject({
      success: true,
      source: {
        lastFilteredCount: 4,
        lastFilteredNames: ['剩余流量：97.31 GB', 'Telegram', '续费说明', '美国洛杉矶 02'],
      },
    })
    const after = await readCatalog(env)
    expect(after.nodes.map(({ id, missingSince }) => ({ id, missingSince }))).toEqual([
      { id: seeded.nodes.find(({ originalName }) => originalName === '日本东京 01')!.id, missingSince: undefined },
      { id: seeded.nodes.find(({ originalName }) => originalName === '香港 IEPL 03')!.id, missingSince: REFRESH_AT },
    ])
  })

  it('removes only the filtered source from a shared node', async () => {
    const real = ssLine('日本东京 01')
    const { source } = await createRemoteSource(true, real)
    const other = await createSource(env, { type: 'manual', name: 'Other source', content: real }, { now: NOW })
    const seeded = await readCatalog(env)
    const [shared, duplicate] = seeded.nodes
    shared.sourceIds.push(other.source.id)
    shared.rawVariants.push(...duplicate.rawVariants)
    seeded.nodes = [shared]
    await writeCatalog(env, seeded, NOW)

    const filteredName = 'https://example.com'
    await expect(refreshSource(env, source.id, {
      now: REFRESH_AT, fetcher: async () => new Response(ssLine(filteredName)),
    })).resolves.toMatchObject({ success: true, source: { lastFilteredNames: [filteredName, '日本东京 01'] } })
    const after = await readCatalog(env)
    expect(after.nodes).toEqual([{
      ...shared, sourceIds: [other.source.id], rawVariants: duplicate.rawVariants, updatedAt: REFRESH_AT,
    }])

    // A valid name at the same endpoint must still be importable for the first source.
    await expect(refreshSource(env, source.id, {
      fetcher: async () => new Response([ssLine(filteredName), real].join('\n')),
    })).resolves.toMatchObject({ success: true })
    const resynced = await readCatalog(env)
    expect(resynced.nodes.map(({ sourceIds }) => sourceIds)).toEqual([[other.source.id], [source.id]])
    expect(new Set(resynced.nodes.map(({ fingerprint }) => fingerprint)).size).toBe(2)
  })

  it('keeps nodes when a remote refresh fails with keepOnFailure enabled', async () => {
    const { source } = await createRemoteSource(true)
    const before = await readCatalog(env)
    await expect(failRemoteRefresh(source.id)).resolves.toMatchObject({
      success: false,
      source: { keepOnFailure: true, lastErrorCode: 'REMOTE_HTTP_ERROR', lastSuccessAt: NOW },
    })
    expect((await readCatalog(env)).nodes).toEqual(before.nodes)
  })

  it('keeps last-good nodes even if the legacy keepOnFailure setting was disabled', async () => {
    const { source } = await createRemoteSource(true)
    await updateSource(env, source.id, { keepOnFailure: false })
    await updateSource(env, source.id, { name: 'Renamed source' })
    expect((await readCatalog(env)).nodes).toHaveLength(1)
    await expect(refreshSource(env, source.id, {
      now: REFRESH_AT,
      fetcher: async () => new Response(JSON.stringify([{ type: 'direct' }])),
    })).resolves.toMatchObject({
      success: false,
      source: { keepOnFailure: false, lastErrorCode: 'IMPORT_ZERO_NODES', lastSuccessAt: NOW, lastAttemptAt: REFRESH_AT },
    })
    const after = await readCatalog(env)
    expect(after.sources[0].lastErrorCode).toBe('IMPORT_ZERO_NODES')
    expect(after.nodes).toHaveLength(1)
  })

  it('keeps retained nodes after a failed refresh with keepOnFailure disabled', async () => {
    const { source } = await createRemoteSource(false)
    const before = await readCatalog(env)
    const [node] = before.nodes
    node.retained = true
    await writeCatalog(env, before, NOW)

    expect((await failRemoteRefresh(source.id)).success).toBe(false)
    expect((await readCatalog(env)).nodes).toEqual([node])
  })

  it('preserves both independently imported sources after a network error', async () => {
    const shared = ssLine('Shared node')
    const { source } = await createRemoteSource(false, shared)
    await createSource(env, {
      type: 'manual',
      name: 'Other source',
      content: `${shared}\n${ssLine('Other node', 'other', 'other.example.com')}`,
    }, { now: NOW })
    const before = await readCatalog(env)
    expect(before.nodes.filter(({ server }) => server === 'ss.example.com')).toHaveLength(2)
    expect((await failRemoteRefresh(source.id)).success).toBe(false)
    expect((await readCatalog(env)).nodes).toEqual(before.nodes)
  })

  it('keeps manual naming and order through remote disappearance and recovery', async () => {
    const first = ssLine('Source name')
    const other = ssLine('Second', 'other', 'other.example.com')
    const { source } = await createRemoteSource(true, `${first}\n${other}`)
    const catalog = await readCatalog(env)
    Object.assign(catalog.nodes[0], { displayName: 'Administrator name', displayNameOverride: 'Administrator name', order: 9 })
    await writeCatalog(env, catalog, NOW)
    const sync = (now: string, content: string) => refreshSource(env, source.id, { now, fetcher: async () => new Response(content) })

    await sync(REFRESH_AT, other)
    expect((await readCatalog(env)).nodes[0]).toMatchObject({ id: 'node_1', order: 9, missingSince: REFRESH_AT, lastSeenAt: NOW })
    const restoredAt = '2026-07-23T02:00:00.000Z'
    await sync(restoredAt, `${other}\n${ssLine('Source rename')}`)
    const restored = (await readCatalog(env)).nodes[0]
    expect(restored).toMatchObject({ id: 'node_1', displayName: 'Administrator name', order: 9, lastSeenAt: restoredAt })
    expect(restored.missingSince).toBeUndefined()

    await sync('2026-07-23T03:00:00.000Z', other)
    await sync('2026-07-24T03:00:00.000Z', other)
    expect((await readCatalog(env)).nodes.map(({ id }) => id)).toEqual(['node_2'])
  })

  it('overlaps three fetches, rejects duplicate refresh and merges a late failure', async () => {
    const ids: string[] = []
    for (const name of ['A', 'B', 'C']) {
      const { source } = await createSource(env, {
        type: 'remote', name, url: 'https://feed.example.com/source', refreshIntervalMinutes: 15,
      }, { now: NOW, fetcher: async () => new Response(ssLine(name, name)) })
      ids.push(source.id)
    }
    const original = await readCatalog(env)
    const old = original.nodes.find(node => node.sourceIds.includes(original.sources[2].id))
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let count = 0
    const pending = ids.map((id, index) => refreshSource(env, id, {
      now: REFRESH_AT, fetcher: async () => {
        count++
        await gate
        return index === 2 ? new Response(null, { status: 503 }) : new Response(ssLine('New', id))
      },
    }))
    try {
      await vi.waitFor(() => expect(count).toBe(3))
      await expect(refreshSource(env, ids[0], { fetcher: async () => {
        count++
        return new Response(null, { status: 503 })
      } })).rejects.toThrow('CATALOG_SYNC_BUSY')
    } finally {
      release()
    }
    expect((await Promise.all(pending)).map(result => result.success)).toEqual([true, true, false])
    expect(count).toBe(3)
    const saved = await readCatalog(env)
    expect(saved.nodes).toContainEqual(old)
    expect(saved.sources.map(source => source.lastSuccessAt)).toEqual([REFRESH_AT, REFRESH_AT, NOW])
    expect(saved.sources[2].lastErrorCode).toBeTruthy()
    const refreshed = saved.nodes.filter(node => node.lastSeenAt === REFRESH_AT)
    expect(refreshed.map(node => node.sourceIds).sort()).toEqual([[ids[0]], [ids[1]]])
  })

  it('preserves ciphertext and raw variants of a different source during refresh', async () => {
    env.CATALOG_ENCRYPT_AT_REST = 'true'
    try {
      const first = await createRemoteSource(true)
      const other = await createRemoteSource(true, ssLine('Other', 'other'))
      const stored = () => env.DB.prepare(`SELECT n.credentials, v.id, v.raw
        FROM nodes n JOIN node_raw_variants v ON n.id=v.node_id WHERE v.source_id=?`)
        .bind(other.source.id).first<{ credentials: string, id: number, raw: string }>()
      const before = await stored()
      expect(before?.credentials).toContain('subpanelEncrypted')
      expect(before?.raw).toMatch(/^subpanel:encrypted:/u)
      await refreshSource(env, first.source.id, {
        now: REFRESH_AT, fetcher: async () => new Response(ssLine('New', 'new')),
      })
      expect(await stored()).toEqual(before)
    } finally {
      delete env.CATALOG_ENCRYPT_AT_REST
    }
  })

  it('does not rebase a confirmed preview across an independent edit', async () => {
    const { source } = await createRemoteSource(true)
    const other = await createSource(env, { type: 'manual', name: 'Other', content: ssLine('Other', 'other') })
    const preview = await previewSourceSync(env, source.id, { fetcher: async () => new Response(ssLine('New')) })
    await updateSource(env, other.source.id, { name: 'Changed' })
    await expect(refreshSource(env, source.id, { previewId: preview.id })).rejects.toThrow('CATALOG_PREVIEW_STALE')
  })

  it('replays the merge after a real revision conflict without refetching', async () => {
    const { source } = await createRemoteSource(true)
    const fetcher = vi.fn(async () => new Response(ssLine('New', 'new')))
    const write = repository.writeCatalog
    const spy = vi.spyOn(repository, 'writeCatalog').mockImplementationOnce(async (...args) => {
      await createSource(env, { type: 'manual', name: 'Concurrent', content: ssLine('Other', 'other') })
      return write(...args)
    })
    try {
      expect((await refreshSource(env, source.id, { fetcher })).success).toBe(true)
      expect(fetcher).toHaveBeenCalledOnce()
      expect((await readCatalog(env)).sources.map(item => item.name)).toContain('Concurrent')
      expect(spy.mock.calls.length).toBeGreaterThanOrEqual(3)
    } finally {
      spy.mockRestore()
    }
  })

  it('limits one operation per source and records cancellation without changing catalog data', async () => {
    const { source } = await createRemoteSource(true)
    const original = await readCatalog(env)
    let started!: () => void
    const ready = new Promise<void>((resolve) => { started = resolve })
    const pending = previewSourceSync(env, source.id, { fetcher: async (_url, init) => {
      started()
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      })
    } })
    const cancelled = expect(pending).rejects.toThrow('REMOTE_CANCELLED')
    await ready
    await expect(previewSourceSync(env, source.id)).rejects.toThrow('CATALOG_SYNC_BUSY')
    expect(await cancelSourceSync(env, source.id)).toBe(true)
    await cancelled
    expect(await readCatalog(env)).toEqual(original)
    expect(await env.DB.prepare("SELECT status FROM catalog_sync_runs WHERE status = 'cancelled'").first()).toEqual({ status: 'cancelled' })
  })

  it('rejects an update based on an older D1 catalog revision', async () => {
    const { source } = await createRemoteSource(true)
    const stale = await readCatalog(env)
    await updateSource(env, source.id, { name: 'Saved first' })
    await expect(writeCatalog(env, stale)).rejects.toMatchObject({ status: 409 })
    expect((await readCatalog(env)).sources[0].name).toBe('Saved first')
  })

  it('stores the expected 187 nodes across four sources in D1', async () => {
    for (const [source, size] of [50, 24, 44, 69].entries()) {
      const content = Array.from({ length: size }, (_, index) =>
        ssLine(`Node ${source}-${index}`, 'fixture', `node-${source}-${index}.example.com`)).join('\n')
      await createSource(env, { type: 'manual', name: `Fixture ${source}`, content }, { now: NOW })
    }
    expect((await readCatalog(env)).nodes).toHaveLength(187)
  })

  it('rejects an import that would exceed the catalog limit', async () => {
    const content = Array.from({ length: MAX_NODES + 1 }, (_, index) => ssLine(`Node ${index}`, `password-${index}`, `node-${index}.example.com`)).join('\n')
    await expect(createSource(env, { type: 'manual', name: 'Too many', content }, { now: NOW })).rejects.toThrow('CATALOG_NODE_LIMIT')
    expect(await env.DATA.get('state:catalog')).toBeNull()
    const nodes = await env.DB.prepare('SELECT COUNT(*) AS count FROM nodes').first<{ count: number }>()
    expect(nodes?.count).toBe(0)
  })
})

it('rejects a confirmed preview after a backend switch at the same revision', async () => {
  const { source } = await createSource(env, {
    type: 'remote', name: 'Remote', url: 'https://feed.example.com/source',
    refreshIntervalMinutes: 15, deferSync: true,
  })
  const preview = await previewSourceSync(env, source.id, { fetcher: async () => new Response(ssLine('New')) })
  const original = JSON.stringify(await readCatalog(env))
  await env.DATA.put(CATALOG_KEY, original)
  await deleteSettings(env.DB, [CATALOG_D1_READY_KEY])
  await expect(refreshSource(env, source.id, { previewId: preview.id })).rejects.toThrow('CATALOG_PREVIEW_STALE')
  expect(await env.DATA.get(CATALOG_KEY)).toBe(original)
})
