import type { ActionContext } from '../admin/actions/registry.js'
import { apiError } from '../platform/api-error.js'
import { listAdminShares } from './service.js'
import type { ShareView } from './schema.js'

type ShareScope = { type: 'unified' } | { type: 'template'; templateId: string }

export async function resolveAdminShareTarget(db: D1Database, input: {
  userId?: string
  subscriptionId?: string
  scope?: ShareScope
}) {
  const target = input.userId && input.scope ? { ownerUserId: input.userId, scope: input.scope } : null
  const legacy = input.subscriptionId ? await db.prepare(`
    SELECT r.user_id, p.id AS plan_id
    FROM redemptions r JOIN redeem_codes c ON c.id=r.code_id
    JOIN plan_definitions p ON p.id=c.plan_id
    WHERE r.issued_subscription_id=?
    GROUP BY r.user_id, p.id LIMIT 2
  `).bind(input.subscriptionId).all<{ user_id: string; plan_id: string }>() : null
  const matched = legacy?.results.length === 1 ? legacy.results[0] : null
  const resolved = target ?? (matched ? {
    ownerUserId: matched.user_id, scope: { type: 'template' as const, templateId: matched.plan_id },
  } : null)
  if (!resolved) throw apiError(404, 'SUBSCRIPTION_NOT_FOUND', '订阅不存在')
  return resolved
}

export async function visibleAdminShare(env: Parameters<typeof listAdminShares>[0], id: string, userScope: ActionContext['userScope']): Promise<ShareView> {
  const shares = await listAdminShares(env, {})
  const share = shares.find(item => item.id === id)
  if (!share || (userScope !== 'all' && !userScope.includes(share.ownerUserId))) {
    throw apiError(404, 'SHARE_NOT_FOUND', '分享不存在')
  }
  return share
}

export function shareOwnerVisible(userScope: ActionContext['userScope'], ownerUserId: string) {
  return userScope === 'all' || userScope.includes(ownerUserId)
}
