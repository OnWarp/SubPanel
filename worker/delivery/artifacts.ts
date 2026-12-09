import { readCatalogFromD1 } from '../catalog/d1-repository.js'
import type { CatalogSnapshot } from '../catalog/schema.js'
import { CATALOG_SETTING_KEYS, readSettingMap, type DataEnv } from '../db/module-switch.js'
import { apiError } from '../platform/api-error.js'

const catalogCache = new WeakMap<D1Database, CatalogSnapshot>()

export async function readArtifactCatalog(env: DataEnv): Promise<CatalogSnapshot> {
  const keys = [CATALOG_SETTING_KEYS.revision, CATALOG_SETTING_KEYS.updatedAt]
  const matches = (snapshot: CatalogSnapshot, settings: Map<string, unknown>) =>
    settings.get(keys[0]) === snapshot.revision && settings.get(keys[1]) === snapshot.updatedAt
  const before = await readSettingMap(env.DB, keys)
  const cached = catalogCache.get(env.DB)
  if (cached && matches(cached, before)) return cached

  const latest = await readCatalogFromD1(env.DB)
  const after = await readSettingMap(env.DB, keys)
  if (keys.every(key => before.get(key) === after.get(key))) {
    if (matches(latest, after)) catalogCache.set(env.DB, latest)
    return latest
  }
  catalogCache.delete(env.DB)
  throw apiError(503, 'CATALOG_REFRESH_IN_PROGRESS', '目录正在更新，请稍后重试')
}
