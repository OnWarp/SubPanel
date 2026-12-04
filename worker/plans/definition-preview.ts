import { z } from 'zod'
import { definitionDetail } from './service.js'

export const previewInput = z.strictObject({
  nodeGroupIds: z.array(z.string().min(1).max(512)).max(1000),
})

export const previewResult = z.strictObject({
  nodeCount: z.number().int().nonnegative(),
  nodeGroups: z.array(z.strictObject({
    id: z.string(),
    name: z.string(),
    enabled: z.boolean(),
    nodeCount: z.number().int().nonnegative(),
    empty: z.boolean(),
  })),
  emptyGroupIds: z.array(z.string()),
})

export async function previewSavedDefinition(db: D1Database, id: string) {
  const { nodeCount, nodeGroups } = await definitionDetail(db, id)
  return { nodeCount, nodeGroups, emptyGroupIds: nodeGroups.filter(group => group.empty).map(group => group.id) }
}
