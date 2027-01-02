import type { OverviewRemoteSources } from '../../shared/admin-overview.js'
import { CATALOG_D1_READY_KEY, isModuleReady, type DataEnv } from '../db/module-switch.js'
import { readCatalogKv } from './repository.js'

export async function readOverviewRemoteSources(env: DataEnv): Promise<OverviewRemoteSources> {
  if (!await isModuleReady(env.DB, CATALOG_D1_READY_KEY)) {
    const { sources } = await readCatalogKv(env.DATA)
    const remote = sources.filter(source => source.type === 'remote')
    return {
      total: remote.length,
      enabled: remote.filter(source => source.enabled).length,
      recent: remote.map(({ id, name, enabled, lastAttemptAt, lastErrorCode }) => ({
        id, name, enabled, lastAttemptAt: lastAttemptAt ?? null, failed: Boolean(lastErrorCode),
      })).sort((a, b) => Number(b.failed) - Number(a.failed)
        || (b.lastAttemptAt ?? '').localeCompare(a.lastAttemptAt ?? '') || a.id.localeCompare(b.id, 'en')).slice(0, 5),
    }
  }
  const [counts, recent] = await env.DB.batch([
    env.DB.prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE enabled=1) AS enabled FROM sources WHERE type='remote'`),
    env.DB.prepare(`SELECT id, name, enabled, last_attempt_at AS lastAttemptAt, last_error_code IS NOT NULL AS failed
      FROM sources WHERE type='remote' ORDER BY failed DESC, last_attempt_at DESC, id LIMIT 5`),
  ])
  return {
    ...counts.results[0] as { total: number; enabled: number },
    recent: (recent.results as (Omit<OverviewRemoteSources['recent'][number], 'enabled' | 'failed'> & {
      enabled: 0 | 1; failed: 0 | 1
    })[]).map(row => ({ ...row, enabled: row.enabled === 1, failed: row.failed === 1 })),
  }
}
