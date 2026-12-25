import { z } from 'zod'
import { definitionDetail } from './service.js'

export const previewResult = z.strictObject({
  nodeCount: z.number().int().nonnegative(),
  nodeIds: z.array(z.string()),
})

export async function previewSavedDefinition(db: D1Database, id: string) {
  const { nodeCount } = await definitionDetail(db, id)
  const { results } = await db.prepare(
    `SELECT m.node_id FROM plan_node_members m JOIN nodes n ON n.id=m.node_id AND n.enabled=1
     WHERE m.plan_id=? AND m.relation='included' ORDER BY m.position, m.node_id`,
  ).bind(id).all<{ node_id: string }>()
  return { nodeCount, nodeIds: results.map(row => row.node_id) }
}
