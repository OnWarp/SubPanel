import { z } from 'zod'
import { nodeSchema, type Node } from '../catalog/schema.js'
import { projectUpstreamPreviewNode } from '../catalog/upstream-node-preview.js'
import { classifyCatalogName } from '../catalog/regions.js'
import { apiError } from '../platform/api-error.js'
import type { UpstreamNodePreview } from '../../shared/upstream-node-preview.js'

export const providerNodesSchema = z.array(nodeSchema.omit({ id: true }).extend({ id: z.string().min(1) }))
  .refine(nodes => new Set(nodes.map(node => node.id)).size === nodes.length)

export function deliveryStorageMissing(error: unknown) {
  return error instanceof Error &&
    /no such table: (?:main\.)?provider_(?:node_cache|usage_snapshots|slots|pools|jobs)\b/.test(error.message)
}

function decodeCachedNodes(json: string) {
  try {
    const parsed = providerNodesSchema.safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}

export async function readProviderNodePreview(db: D1Database, accountId: string): Promise<UpstreamNodePreview> {
  const { results } = await db.prepare(`SELECT a.workspace_count, p.workspace_number, s.region, c.nodes_json
    FROM provider_accounts a
    LEFT JOIN provider_pools p ON p.provider_account_id=a.id AND p.workspace_number IS NOT NULL
    LEFT JOIN provider_slots s ON s.pool_id=p.id
    LEFT JOIN provider_node_cache c ON c.slot_id=s.id
    WHERE a.id=?
    ORDER BY p.created_at, p.id, s.id`).bind(accountId)
    .all<{ workspace_count: number | null; workspace_number: string | null; region: string | null; nodes_json: string | null }>()
  if (!results.length) throw apiError(404, 'PROVIDER_ACCOUNT_NOT_FOUND', '供应账户不存在')

  const nodes = results.flatMap(row => {
    if (!row.nodes_json) return []
    return decodeCachedNodes(row.nodes_json).map(node => {
      const regionLabel = node.regionLabel ?? [node.region, row.region, node.displayName]
        .map(value => value ? classifyCatalogName(value) : undefined)
        .find(label => label && label !== 'other') ?? 'other'
      return projectUpstreamPreviewNode({ ...node, regionLabel })
    })
  })
  const { workspace_number: workspace, workspace_count: testedCount } = results[0]
  const hasWorkspace = workspace !== null || (testedCount ?? 0) > 0
  return { nodes, emptyReason: nodes.length ? null : hasWorkspace ? 'no-nodes' : 'no-workspace' }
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
    return decodeCachedNodes(row.nodes_json).filter(node => node.enabled).map((node): { instanceId: string; node: Node } => ({
      instanceId: row.instanceId,
      node: { ...node, id: `provider:${encodeURIComponent(row.id)}:${encodeURIComponent(node.id)}` },
    }))
  })
}
