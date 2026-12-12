import { pageMeta } from '../../shared/pagination.js'
import { activationView } from './activation-state.js'
import { countInstances, listInstances } from './entitlements.js'
import { definitionDetail } from './service.js'

export async function listDefinitionUsers(db: D1Database, planId: string, page: Parameters<typeof listInstances>[2]) {
  const plan = await definitionDetail(db, planId)
  const now = Date.now()
  const instances = await listInstances(db, { planId: plan.id }, page, now)
  const total = await countInstances(db, { planId: plan.id }, page, now)
  const userIds = [...new Set(instances.map(row => row.user_id))]
  const names = userIds.length
    ? await db.prepare('SELECT id, username FROM users WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(userIds)).all<{ id: string; username: string }>()
    : { results: [] as { id: string; username: string }[] }
  const usernames = new Map(names.results.map(user => [user.id, user.username]))
  return { instances: instances.map(row => ({ ...row, ...activationView(row, now),
    nodeCount: row.deadline_at != null && row.activated_at == null ? 0 : plan.nodeCount,
    username: usernames.get(row.user_id) ?? row.user_id })), plan: {
    id: plan.id, name: plan.name, nodeCount: plan.nodeCount, instanceCount: plan.instanceCount, userCount: plan.userCount, stats: plan.stats,
  }, ...pageMeta(page, total, instances.length) }
}
