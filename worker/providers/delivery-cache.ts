import { z } from 'zod'
import { nodeSchema, type Node } from '../catalog/schema.js'

export const providerNodesSchema = z.array(nodeSchema.omit({ id: true }).extend({ id: z.string().min(1) }))
  .refine(nodes => new Set(nodes.map(node => node.id)).size === nodes.length)

export function deliveryStorageMissing(error: unknown) {
  return error instanceof Error &&
    /no such table: (?:main\.)?provider_(?:node_cache|usage_snapshots|slots|pools|jobs)\b/.test(error.message)
}

export async function readProviderNodes(db: D1Database, userId: string, instanceIds: string[]) {
  if (!instanceIds.length) return []
  const rows = await db.prepare(`SELECT s.id, s.user_plan_instance_id AS instanceId, c.nodes_json
    FROM provider_slots s JOIN provider_node_cache c ON c.slot_id=s.id
    JOIN provider_pools p ON p.id=s.pool_id
    WHERE s.user_id=? AND s.user_plan_instance_id IN (SELECT value FROM json_each(?))
      AND s.status='active' AND p.status='active'
    ORDER BY s.id`).bind(userId, JSON.stringify(instanceIds))
    .all<{ id: string; instanceId: string; nodes_json: string }>()
    .catch(error => {
      if (deliveryStorageMissing(error)) return null
      throw error
    })
  return (rows?.results ?? []).flatMap(row => {
    let parsed: ReturnType<typeof providerNodesSchema.safeParse>
    try { parsed = providerNodesSchema.safeParse(JSON.parse(row.nodes_json)) } catch { return [] }
    if (!parsed.success) return []
    return parsed.data.filter(node => node.enabled).map((node): { instanceId: string; node: Node } => ({
      instanceId: row.instanceId,
      node: { ...node, id: `provider:${encodeURIComponent(row.id)}:${encodeURIComponent(node.id)}` },
    }))
  })
}
