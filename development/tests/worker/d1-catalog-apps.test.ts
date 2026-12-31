import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { clearAppsStorage } from '../../../worker/apps/d1-repository'
import { readApps, writeApps } from '../../../worker/apps/repository'
import type { AppsSnapshot } from '../../../worker/apps/schema'
import { clearCatalogStorage } from '../../../worker/catalog/d1-repository'
import { createSource, deleteSource, replaceSourceContent } from '../../../worker/catalog/import-service'
import { readCatalog, writeCatalog, writeCatalogEdit, CATALOG_KEY } from '../../../worker/catalog/repository'
import type { CatalogSnapshot } from '../../../worker/catalog/schema'
import {
  APPS_D1_READY_KEY,
  CATALOG_D1_READY_KEY,
  isModuleReady,
} from '../../../worker/db/module-switch'
import { getOrCreateCryptoMaterial } from '../../../worker/platform/crypto'
import { runModuleImport } from '../../../worker/migration/run'
import { applyMigrations } from './d1'
import { resetData } from './helpers'

const NOW = '2026-07-23T00:00:00.000Z'
const LATER = '2026-07-23T01:00:00.000Z'
const ENCRYPTED = {
  version: 1 as const,
  algorithm: 'AES-GCM' as const,
  iv: 'A'.repeat(16),
  ciphertext: 'B'.repeat(32),
}

function catalogFixture(): CatalogSnapshot {
  return {
    schemaVersion: 2,
    revision: 4,
    updatedAt: NOW,
    nextSourceId: 4,
    nextNodeId: 3,
    sources: [
      {
        id: 'src_1',
        name: 'Remote',
        type: 'remote',
        enabled: true,
        encryptedUrl: ENCRYPTED,
        encryptedHeaders: ENCRYPTED,
        refreshIntervalMinutes: 60,
        detectedFormat: 'mihomo',
        warnings: [],
        lastAttemptAt: NOW,
        lastSuccessAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: 'src_2',
        name: 'Manual',
        type: 'manual',
        enabled: true,
        encryptedContent: ENCRYPTED,
        warnings: [{ code: 'PARTIAL', message: 'kept', line: 2 }],
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: 'src_3',
        name: 'File',
        type: 'file',
        enabled: false,
        encryptedContent: ENCRYPTED,
        detectedFormat: 'sing-box',
        warnings: [],
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    nodes: [
      {
        id: 'node_1',
        protocol: 'vless',
        displayName: 'Reality',
        server: 'example.com',
        port: 443,
        credentials: { uuid: '11111111-1111-4111-8111-111111111111', flow: 'xtls-rprx-vision' },
        tls: { enabled: true, reality: { publicKey: 'public-key', shortId: 'short-id' } },
        transport: { type: 'ws', path: '/edge' },
        extensions: { custom: ['keep', true] },
        fingerprint: 'fp-node-1',
        sourceIds: ['src_1', 'src_2'],
        rawVariants: [
          { sourceId: 'src_1', format: 'mihomo', raw: 'vless://one', extensions: { cert: 'raw-cert' } },
          { sourceId: 'src_2', format: 'uri-list', raw: 'vless://two', extensions: {} },
        ],
        enabled: true,
        retained: false,
        order: 2,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: 'node_2',
        protocol: 'trojan',
        displayName: 'Kept',
        server: 'trojan.example.com',
        port: 443,
        credentials: { password: 'secret' },
        extensions: {},
        fingerprint: 'fp-node-2',
        sourceIds: ['src_3'],
        rawVariants: [{ sourceId: 'src_3', format: 'sing-box', raw: 'trojan://kept', extensions: {} }],
        enabled: false,
        retained: true,
        order: 1,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
  }
}

function appsFixture(): AppsSnapshot {
  return {
    schemaVersion: 1,
    revision: 2,
    updatedAt: NOW,
    nextAppId: 3,
    nextPlatformId: 3,
    apps: [
      {
        id: 'app_1',
        name: '面板',
        description: '简介说明',
        enabled: true,
        sortOrder: 2,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: 'app_2',
        name: '另一个',
        description: '',
        enabled: false,
        sortOrder: 1,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    platforms: [
      {
        id: 'plt_1',
        appId: 'app_1',
        platform: 'ios',
        downloadUrl: 'https://cdn.example.com/ios',
        documentationUrl: 'https://example.com/docs/ios',
        sortOrder: 3,
        createdAt: NOW,
        updatedAt: NOW,
      },
      {
        id: 'plt_2',
        appId: 'app_1',
        platform: 'android',
        downloadUrl: 'https://cdn.example.com/app.apk',
        sortOrder: 2,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
  }
}

async function counts(table: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS count FROM ${table}`).first<{ count: number }>()
  return Number(row?.count ?? 0)
}

beforeEach(async () => {
  await resetData()
  await applyMigrations()
  await clearCatalogStorage(env.DB)
  await clearAppsStorage(env.DB)
  await env.DB.prepare('DELETE FROM system_settings WHERE key IN (?, ?)').bind(CATALOG_D1_READY_KEY, APPS_D1_READY_KEY).run()
})

describe('catalog D1 repository and import', () => {
  async function seedCatalog() {
    await env.DATA.put(CATALOG_KEY, JSON.stringify(catalogFixture()))
    await runModuleImport(env, 'catalog', NOW)
    return readCatalog(env)
  }

  it('replays independent node edits from one revision and rejects a stale edit to the same node', async () => {
    const base = await seedCatalog()
    const edit = (index: number, displayName: string) =>
      writeCatalogEdit(env, base, { node: { ...base.nodes[index], displayName, updatedAt: LATER } }, LATER)
    await Promise.all([edit(0, 'First'), edit(1, 'Second')])
    expect((await readCatalog(env)).nodes.map(node => node.displayName)).toEqual(['First', 'Second'])
    const latest = await readCatalog(env)
    const results = await Promise.allSettled(['A', 'B'].map(displayName =>
      writeCatalogEdit(env, latest, { node: { ...latest.nodes[0], displayName } }, LATER)))
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(result => result.status === 'rejected')).toMatchObject({
      reason: { status: 409, code: 'CATALOG_WRITE_CONFLICT' },
    })
    expect((await readCatalog(env)).revision).toBe(base.revision + 3)
  })

  it('leaves other rows and unchanged variants untouched during edits and a source replacement', async () => {
    const base = await seedCatalog()
    await getOrCreateCryptoMaterial(env.DATA)
    const guards = [
      ['nodes', "OLD.id = 'node_2'"],
      ['sources', "OLD.id != 'src_2'"],
      ['node_raw_variants', "OLD.source_id != 'src_2'"],
    ].flatMap(([table, condition]) => ['UPDATE', 'DELETE'].map(operation => ({
      name: 'protect_' + table + operation, operation, table, condition,
    })))
    await env.DB.batch(guards.map(({ name, operation, table, condition }) => env.DB.prepare(
      `CREATE TRIGGER ${name} BEFORE ${operation} ON ${table} WHEN ${condition}
       BEGIN SELECT RAISE(ABORT, 'unrelated row changed'); END`)))
    try {
      const variants = () => env.DB.prepare('SELECT id FROM node_raw_variants ORDER BY id').all()
      const before = (await variants()).results
      await writeCatalogEdit(env, base, { node: { ...base.nodes[0], enabled: false } }, LATER)
      expect((await variants()).results).toEqual(before)
      await replaceSourceContent(env, 'src_2', `ss://${btoa('aes-128-gcm:password')}@added.example.com:8388#Added`, { now: LATER })
      expect((await readCatalog(env)).nodes.find(node => node.id === 'node_2')).toEqual(base.nodes[1])
    } finally {
      await env.DB.batch(guards.map(({ name }) => env.DB.prepare('DROP TRIGGER ' + name)))
    }
  })

  it('keeps KV until the flag is set and then reads the same snapshot from D1', async () => {
    const saved = await writeCatalog(env, catalogFixture(), NOW)
    expect(structuredClone(await readCatalog(env))).toEqual(structuredClone(saved))
    expect(await counts('sources')).toBe(0)
    expect(await env.DATA.get(CATALOG_KEY)).not.toBeNull()
    const kvRaw = await env.DATA.get(CATALOG_KEY)

    const report = await runModuleImport(env, 'catalog', LATER)
    expect(report).toMatchObject({
      module: 'catalog',
      skipped: 0,
      anomalies: [],
      ready: true,
      counts: {
        sources: 3,
        nodes: 2,
        nodeRawVariants: 3,
      },
    })
    expect(report.converted).toBe(3 + 2 + 3)
    expect(structuredClone(await readCatalog(env))).toEqual(structuredClone(saved))
    expect(await isModuleReady(env.DB, CATALOG_D1_READY_KEY)).toBe(true)

    const migrated = await readCatalog(env)
    const renamed = {
      ...migrated,
      sources: migrated.sources.map((source) => source.id === 'src_2' ? { ...source, name: 'Renamed' } : source),
    }
    const updated = await writeCatalog(env, renamed, LATER)
    expect(updated.sources.find((source) => source.id === 'src_2')?.name).toBe('Renamed')
    expect(updated.revision).toBe(saved.revision + 1)
    expect(await readCatalog(env)).toEqual(updated)
    expect(await env.DATA.get(CATALOG_KEY)).toBe(kvRaw)
    expect(await counts('sources')).toBe(3)

    const again = await runModuleImport(env, 'catalog', LATER)
    expect(again.counts).toEqual(report.counts)
    expect(await counts('sources')).toBe(3)
    expect(await counts('nodes')).toBe(2)
    expect(await counts('node_raw_variants')).toBe(3)
    expect(structuredClone(await readCatalog(env))).toEqual(structuredClone(saved))
    const node = (await readCatalog(env)).nodes.find((item) => item.id === 'node_1')
    expect(node?.sourceIds).toEqual(['src_1', 'src_2'])
    expect(node?.rawVariants.map((variant) => variant.raw)).toEqual(['vless://one', 'vless://two'])
  })

  it('rejects a corrupt KV snapshot without setting the flag', async () => {
    await env.DATA.put(CATALOG_KEY, '{broken')
    await expect(runModuleImport(env, 'catalog')).rejects.toThrow('Catalog 快照无法读取')
    expect(await isModuleReady(env.DB, CATALOG_D1_READY_KEY)).toBe(false)
  })

  it('updates and deletes catalog rows through the D1 repository', async () => {
    await runModuleImport(env, 'catalog', NOW)
    await env.DATA.put(CATALOG_KEY, JSON.stringify(catalogFixture()))
    await runModuleImport(env, 'catalog', NOW)
    const line = `ss://${btoa('aes-128-gcm:password')}@added.example.com:8388#Added`
    const created = await createSource(env, { type: 'manual', name: 'Added', content: line }, { now: LATER })
    expect(created.success).toBe(true)
    expect(await counts('sources')).toBe(4)
    expect(await env.DATA.get(CATALOG_KEY)).not.toContain('Added')
    await deleteSource(env, created.source.id, { now: LATER })
    const after = await readCatalog(env)
    expect(after.sources.map((source) => source.id)).toEqual(['src_1', 'src_2', 'src_3'])
    expect(await counts('sources')).toBe(3)
  })
})

describe('apps D1 repository and import', () => {
  it('round-trips apps from KV into D1 and ignores a second import', async () => {
    const saved = await writeApps(env, appsFixture(), NOW)
    expect(await counts('apps')).toBe(0)
    const kvRaw = await env.DATA.get('state:apps')

    const report = await runModuleImport(env, 'apps', LATER)
    expect(report).toMatchObject({
      module: 'apps',
      skipped: 0,
      anomalies: [],
      ready: true,
      counts: { apps: 2, platforms: 2 },
    })
    expect(structuredClone(await readApps(env))).toEqual(structuredClone(saved))

    const migrated = await readApps(env)
    await writeApps(env, {
      ...migrated,
      apps: migrated.apps.map((app) => app.id === 'app_2' ? { ...app, name: '改名' } : app),
    }, LATER)
    expect((await readApps(env)).apps.find((app) => app.id === 'app_2')?.name).toBe('改名')
    expect(await env.DATA.get('state:apps')).toBe(kvRaw)

    const again = await runModuleImport(env, 'apps', LATER)
    expect(again.counts).toEqual(report.counts)
    expect(await counts('apps')).toBe(2)
    expect(await counts('app_platforms')).toBe(2)
    expect(structuredClone(await readApps(env))).toEqual(structuredClone(saved))
    const stored = await readApps(env)
    expect(stored.apps.map((app) => app.id)).toEqual(['app_1', 'app_2'])
    expect(stored.platforms.map((platform) => platform.id)).toEqual(['plt_1', 'plt_2'])
    expect(stored.platforms[0].documentationUrl).toBe('https://example.com/docs/ios')
    expect(stored.platforms[1].documentationUrl).toBeUndefined()
  })
})

it('rejects KV snapshots after cutover even with identical revisions', async () => {
  const apps = await readApps(env)
  const catalog = await readCatalog(env)
  await runModuleImport(env, 'apps', NOW)
  await runModuleImport(env, 'catalog', NOW)
  await expect(writeApps(env, { ...apps }, LATER)).rejects.toMatchObject({ status: 409 })
  await expect(writeCatalog(env, { ...catalog }, LATER)).rejects.toMatchObject({ status: 409 })
})

it('refuses audited app writes before touching KV', async () => {
  await expect(writeApps(env, appsFixture(), NOW, () => [env.DB.prepare('SELECT * FROM missing_audit')]))
    .rejects.toMatchObject({ status: 409, code: 'APPS_NOT_READY' })
  expect(await env.DATA.get('state:apps')).toBeNull()
})

it('rejects D1 snapshots after rollback without creating KV state', async () => {
  await runModuleImport(env, 'apps', NOW)
  await runModuleImport(env, 'catalog', NOW)
  const apps = await readApps(env)
  const catalog = await readCatalog(env)
  await env.DB.prepare('DELETE FROM system_settings WHERE key IN (?, ?)').bind(APPS_D1_READY_KEY, CATALOG_D1_READY_KEY).run()
  await expect(writeApps(env, { ...apps }, LATER)).rejects.toMatchObject({ code: 'STORAGE_CHANGED' })
  await expect(writeCatalog(env, { ...catalog }, LATER)).rejects.toMatchObject({ code: 'STORAGE_CHANGED' })
  expect(await env.DATA.get('state:apps')).toBeNull()
  expect(await env.DATA.get(CATALOG_KEY)).toBeNull()
})
