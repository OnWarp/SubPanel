import type { CatalogSnapshot } from '../catalog/schema.js'
import type { DataEnv } from '../db/module-switch.js'
import { EntitlementResolver, readPlanUser, planUserEnabled } from '../plans/entitlements.js'
import { subscriptionNotFound } from './user-access.js'

export async function verifyShadowUser(env: DataEnv, userId: string, now: number, _catalog: CatalogSnapshot) {
  const user = await readPlanUser(env.DB, userId)
  if (!user) throw subscriptionNotFound()
  const resolved = planUserEnabled(user) ? await new EntitlementResolver(env.DB).resolve(user, null, now) : null
  const operations = await env.DB.prepare(`SELECT
    (SELECT count(*) FROM redemptions WHERE user_id=?) AS bindingRedemptions,
    (SELECT count(*) FROM user_binding_requests WHERE user_id=? AND request_id LIKE 'batch-%') AS batchBindingRequests,
    (SELECT count(*) FROM user_subscription_shares WHERE user_id=?
      AND json_extract(record_json,'$.status')='active' AND json_extract(record_json,'$.expiresAt')>?) AS activeScopedShares,
    (SELECT count(*) FROM shares WHERE owner_user_id=? AND status='active' AND expires_at>?) AS activeLegacyShares`)
    .bind(userId, userId, userId, new Date(now).toISOString(), userId, new Date(now).toISOString()).first<{
      bindingRedemptions: number; batchBindingRequests: number; activeScopedShares: number; activeLegacyShares: number
    }>()
  const reasons = operations?.activeLegacyShares ? ['LEGACY_SHARE_SCOPE_REVIEW_REQUIRED'] : []
  return {
    userId, matches: reasons.length === 0, reasons, formatDifferences: [],
    oldNodes: 0, newNodes: resolved?.nodes.length ?? 0, measuredTraffic: null, operations,
  }
}
