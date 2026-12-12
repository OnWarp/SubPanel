import { z } from 'zod'
import { DomainService } from '../domains/domain-service.js'
import { subscriptionNotFound } from '../delivery/user-access.js'
import { instanceFilters } from './admin-input.js'
import { activationView, hasOnlyActivationGatedPlans } from './activation-state.js'
import { countInstances, listInstances, planUserEnabled, readPlanUser } from './entitlements.js'
import { resolveForApi } from './resolve-api.js'
import { listActiveTokens, nodeCountsForPlans, readOwnedInstance } from './service.js'
import { pageMeta } from '../../shared/pagination.js'

export async function readAdminUserPlans(db: D1Database, userId: string, page: z.infer<typeof instanceFilters>) {
  const user = await readPlanUser(db, userId)
  if (!user || user.deleted_at !== null) throw subscriptionNotFound()
  const now = Date.now()
  const instances = await listInstances(db, { userId: user.id }, page, now)
  const total = await countInstances(db, { userId: user.id }, page, now)
  const nodeCounts = await nodeCountsForPlans(db, instances.map(row => row.plan_id))
  const tokens = await listActiveTokens(db, user.id)
  const links = new Map(tokens.map(token => [token.user_plan_id, token.token_ciphertext !== null]))
  const origin = await new DomainService(db).getOrigin('subscription')
  const masked = origin ? `${origin}/s/••••••••` : null
  const aggregateGated = await hasOnlyActivationGatedPlans(db, user.id)
  const aggregateMasked = aggregateGated ? null : masked
  let aggregateNodes = 0
  if (planUserEnabled(user)) aggregateNodes = (await resolveForApi(db, user, null, now)).nodes.length
  return {
    aggregate: { subscriptionUrl: aggregateMasked, issued: !aggregateGated && links.has(null), copyable: !aggregateGated && (links.get(null) ?? true), nodeCount: aggregateNodes },
    instances: instances.map(row => ({ ...row, ...activationView(row, now),
      nodeCount: row.deadline_at != null && row.activated_at == null ? 0 : nodeCounts.get(row.plan_id) ?? 0,
      copyable: (row.deadline_at == null || row.activated_at != null) && (links.get(row.id) ?? true) })),
    ...pageMeta(page, total, instances.length),
  }
}

export async function readAdminInstancePreview(db: D1Database, instanceId: string) {
  const row = await readOwnedInstance(db, instanceId)
  if (!row) throw subscriptionNotFound()
  const user = await readPlanUser(db, row.user_id)
  if (!planUserEnabled(user)) throw subscriptionNotFound()
  const { nodes } = await resolveForApi(db, user, row.id, Date.now())
  return {
    userId: row.user_id,
    nodeCount: nodes.length,
    nodes: nodes.map(({ id, displayName, protocol }) => ({ id, displayName, protocol })),
  }
}
