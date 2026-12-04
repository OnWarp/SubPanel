import { getAdminSubscriptionPlanSummary } from '../plans/admin-summary.js'
import { apiError } from '../platform/api-error.js'
import { listAdminUserRedemptions } from './d1-repository.js'
import { readProfileFields } from './profiles.js'
import { accountsUseD1, findAccountUserById } from './repository.js'
import { toPublicAccountUser } from './schema.js'

export async function readAdminUserDetail(env: Env, userId: string) {
  const accountUser = await findAccountUserById(env, userId)
  if (!accountUser) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  if (await accountsUseD1(env)) {
    const [access, invitationRedemptions] = await Promise.all([
      env.DB.prepare("SELECT count(*) AS count FROM user_plans WHERE user_id=? AND status='active'")
        .bind(userId).first<{ count: number }>(),
      listAdminUserRedemptions(env.DB, userId),
    ])
    return {
      user: { ...toPublicAccountUser(accountUser), ...await readProfileFields(env.DB, userId), subscriptionCount: access?.count ?? 0 },
      entitlement: await getAdminSubscriptionPlanSummary(env.DB, accountUser.id),
      subscriptions: [],
      invitationRedemptions,
    }
  }
  return {
    user: { ...toPublicAccountUser(accountUser), ...await readProfileFields(env.DB, userId), subscriptionCount: 0 },
    entitlement: await getAdminSubscriptionPlanSummary(env.DB, accountUser.id),
    subscriptions: [],
    // KV mode never recorded redemptions once an invite was consumed.
    invitationRedemptions: [],
  }
}
