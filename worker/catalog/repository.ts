import { catalogDependencyChange } from '../delivery/dependencies.js'
import { CATALOG_D1_READY_KEY, isModuleReady, markSnapshot, sameBackend, snapshotUsesD1, type DataEnv } from '../db/module-switch.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { persistCatalogSnapshot, readCatalogFromD1 } from './d1-repository.js'
import {
  catalogSnapshotSchema,
  emptyCatalogSnapshot,
  MAX_NODES,
  upgradeCatalogSnapshot,
  type CatalogSnapshotInput,
  type CatalogSnapshot,
} from './schema.js'

export const CATALOG_KEY = 'state:catalog'
export const MAX_CATALOG_BYTES = 20 * 1024 * 1024
export { MAX_NODES }

export async function readCatalogKv(kv: KVNamespace): Promise<CatalogSnapshot> {
  const raw = await kv.get(CATALOG_KEY)
  if (raw === null) return emptyCatalogSnapshot()

  try {
    return upgradeCatalogSnapshot(JSON.parse(raw))
  } catch {
    throw new Error('Catalog snapshot is corrupt')
  }
}

async function writeCatalogKv(kv: KVNamespace, serialized: string): Promise<void> {
  await kv.put(CATALOG_KEY, serialized)
}

function prepareCatalogWrite(snapshot: CatalogSnapshotInput, now: string): CatalogSnapshot {
  let current: CatalogSnapshot
  try {
    current = upgradeCatalogSnapshot(snapshot)
  } catch {
    throw new Error('Catalog snapshot validation failed')
  }
  const result = catalogSnapshotSchema.safeParse({
    ...current,
    revision: current.revision + 1,
    updatedAt: now,
  })
  if (!result.success) throw new Error('Catalog snapshot validation failed')

  const serialized = JSON.stringify(result.data)
  if (new TextEncoder().encode(serialized).byteLength > MAX_CATALOG_BYTES) {
    throw new Error('Catalog snapshot is too large')
  }
  return result.data
}

export async function readCatalog(env: DataEnv): Promise<CatalogSnapshot> {
  if (await isModuleReady(env.DB, CATALOG_D1_READY_KEY)) return markSnapshot(await readCatalogFromD1(env.DB), true)
  return markSnapshot(await readCatalogKv(env.DATA), false)
}

// Only single-entity edits may be replayed. Structural writes, approvals and
// preview confirmations retain the original snapshot revision as their fence.
export async function writeCatalogEdit(
  env: DataEnv,
  base: CatalogSnapshot,
  edit: { node: CatalogSnapshot['nodes'][number] } | { source: CatalogSnapshot['sources'][number] },
  now: string,
): Promise<CatalogSnapshot> {
  const target = (snapshot: CatalogSnapshot) => 'node' in edit
    ? snapshot.nodes.find(node => node.id === edit.node.id)
    : snapshot.sources.find(source => source.id === edit.source.id)
  const original = JSON.stringify(target(base))
  let current = base
  for (let attempt = 0; ; attempt++) {
    const next = 'node' in edit
      ? { ...current, nodes: current.nodes.map(node => node.id === edit.node.id ? edit.node : node) }
      : { ...current, sources: current.sources.map(source => source.id === edit.source.id ? edit.source : source) }
    try {
      return await writeCatalog(env, next, now, current)
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'CATALOG_WRITE_CONFLICT'
        || attempt >= 5 || !snapshotUsesD1(base)) throw error
      current = await readCatalog(env)
      if (!snapshotUsesD1(current) || JSON.stringify(target(current)) !== original) throw error
    }
  }
}

export async function writeCatalog(
  env: DataEnv,
  snapshot: CatalogSnapshotInput,
  now = new Date().toISOString(),
  base?: CatalogSnapshot,
): Promise<CatalogSnapshot> {
  const next = prepareCatalogWrite(snapshot, now)
  // One backend only: the import flag selects D1, and its absence keeps KV.
  const d1 = await isModuleReady(env.DB, CATALOG_D1_READY_KEY)
  if (!sameBackend(snapshot, d1) || (base && !sameBackend(base, d1))) {
    throw apiError(409, 'STORAGE_CHANGED', '存储已切换，请重新加载后重试')
  }
  if (d1) {
    try {
      const current = base ?? await readCatalogFromD1(env.DB)
      if (current.revision !== snapshot.revision) {
        throw apiError(409, 'CATALOG_WRITE_CONFLICT', '目录已更新，请重新加载后再试')
      }
      const impacts = catalogDependencyChange(current, next)
      const audit = impacts.directNodeIds.length
        ? env.DB.prepare(`INSERT INTO audit_logs (id, action, target_type, detail, created_at)
          SELECT ?, 'compile.invalidate.catalog', 'catalog',
            ?, ?`).bind(crypto.randomUUID(), JSON.stringify(impacts), now)
        : undefined
      await persistCatalogSnapshot(env.DB, next, current, audit)
    } catch (error) {
      if (error instanceof Error && error.message.includes('NOT NULL constraint failed: system_settings.value')) {
        throw apiError(409, 'CATALOG_WRITE_CONFLICT', '目录已更新，请重新加载后再试')
      }
      throw error
    }
  } else {
    const current = await readCatalogKv(env.DATA)
    if (current.revision !== 0 && current.revision !== snapshot.revision) {
      throw apiError(409, 'CATALOG_WRITE_CONFLICT', '目录已更新，请重新加载后再试')
    }
    await writeCatalogKv(env.DATA, JSON.stringify(next))
  }
  return markSnapshot(next, d1)
}
