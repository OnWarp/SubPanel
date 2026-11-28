import { z } from 'zod'
import { apiError } from '../platform/api-error.js'
import { hashToken } from '../platform/crypto.js'
import { ACCOUNTS_D1_READY_KEY, CATALOG_D1_READY_KEY, DELIVERY_D1_READY_KEY, SHARES_D1_READY_KEY,
  isModuleReady, type DataEnv } from '../db/module-switch.js'
import { readArtifactCatalog } from './artifacts.js'
import { verifyShadowUser } from './shadow.js'

export const migrationId = z.string().min(1).max(128)

export async function requireBackfillReady(db: D1Database) {
  const ready = await Promise.all([ACCOUNTS_D1_READY_KEY, CATALOG_D1_READY_KEY, DELIVERY_D1_READY_KEY, SHARES_D1_READY_KEY]
    .map(key => isModuleReady(db, key)))
  if (ready.includes(false)) throw apiError(409, 'MIGRATION_D1_NOT_READY', '迁移数据尚未就绪')
}

export async function inventory(_db: D1Database, _after: string) {
  return {
    users: [], next: null, orphanSamples: [],
    counts: { orphaned: 0, backfilled: 0, activeShares: 0, unusedCodes: 0 }, historicalCodeBatches: [],
  }
}

export async function previewBackfill(_env: DataEnv, userId: string, actor: string) {
  return {
    userId, digest: await hashToken(JSON.stringify([actor, userId])), executed: true, blockers: [], subscriptions: [],
  }
}

export async function executeBackfill(_env: DataEnv, _userId: string, _actor: string, _digest: string) {
  return { executed: true }
}

export async function reconcileBackfill(env: DataEnv, userId: string) {
  const shadow = await verifyShadowUser(env, userId, Date.now(), await readArtifactCatalog(env))
  return { ...shadow, mappings: [] }
}
