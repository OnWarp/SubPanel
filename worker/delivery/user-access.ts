import { apiError } from '../platform/api-error.js'
import { ACCOUNTS_D1_READY_KEY, CATALOG_D1_READY_KEY, isModuleReady } from '../db/module-switch.js'
import type { RenderClient } from '../renderers/index.js'

export const userSubscriptionReady = 'unified_subscription_ready'
export const userSubscriptionPublicReady = 'unified_subscription_public_ready'
export const subscriptionNotFound = () => apiError(404, 'SUBSCRIPTION_NOT_FOUND', '订阅不存在')
export const bindingConflict = () => apiError(409, 'BINDING_CONFLICT', '授权已更新，请刷新后重试')

export async function requireUnifiedSubscription(db: D1Database, publicAccess = false) {
  // The readiness flags are independent rows; read them concurrently instead
  // of paying one sequential D1 round trip per flag on every guarded request.
  const [unifiedReady, publicReady, accountsReady, catalogReady] = await Promise.all([
    isModuleReady(db, userSubscriptionReady),
    isModuleReady(db, userSubscriptionPublicReady),
    isModuleReady(db, ACCOUNTS_D1_READY_KEY),
    isModuleReady(db, CATALOG_D1_READY_KEY),
  ])
  if (!unifiedReady || (publicAccess && !publicReady)) throw subscriptionNotFound()
  if (!accountsReady || !catalogReady) {
    throw apiError(503, 'UNIFIED_SUBSCRIPTION_UNAVAILABLE', '统一订阅暂不可用')
  }
}

export type UserAccess = {
  user_id: string
  token_hash: string | null
  encrypted_token: string | null
  enabled: number | null
  default_client: RenderClient | null
  revision: number | null
  account_enabled: number
  deleted_at: string | null
}

export function readUserAccessStatement(db: D1Database, identity: { userId: string } | { tokenHash: string }) {
  return db.prepare(`SELECT u.id AS user_id, u.enabled AS account_enabled, u.deleted_at,
    t.token_digest AS token_hash, t.token_ciphertext AS encrypted_token, NULL AS default_client,
    CASE WHEN t.id IS NOT NULL THEN (SELECT count(*) FROM subscription_tokens h
      WHERE h.user_id=u.id AND h.scope='aggregate') END AS revision,
    EXISTS (SELECT 1 FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
      WHERE i.user_id=u.id AND i.status='active' AND p.enabled=1 AND p.archived_at IS NULL
        AND (p.owner_user_id IS NULL OR p.owner_user_id=u.id)
        AND i.starts_at<=?1 AND (i.expires_at IS NULL OR i.expires_at>?1)) AS enabled
    FROM users u LEFT JOIN subscription_tokens t
      ON t.user_id=u.id AND t.scope='aggregate' AND t.revoked_at IS NULL
    WHERE ${'userId' in identity ? 'u.id' : 't.token_digest'}=?2`)
    .bind(Date.now(), 'userId' in identity ? identity.userId : identity.tokenHash)
}

export function readUserAccess(db: D1Database, identity: { userId: string } | { tokenHash: string }) {
  return readUserAccessStatement(db, identity).first<UserAccess>()
}

export function accountAvailable(access: UserAccess | null): access is UserAccess {
  return access !== null && access.account_enabled === 1 && access.deleted_at === null
}

export async function unifiedOperationsEnabled(db: D1Database) {
  return await isModuleReady(db, userSubscriptionReady) && await isModuleReady(db, userSubscriptionPublicReady)
}
