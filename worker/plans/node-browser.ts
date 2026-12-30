import { z } from 'zod'
import { apiError } from '../platform/api-error.js'
import { subscriptionDisplayName } from '../delivery/subscription-naming.js'
import { subscriptionNotFound } from '../delivery/user-access.js'
import type { EntitlementResolver } from './entitlements.js'

const cursorSchema = z.tuple([z.string(), z.string()])
const querySchema = z.object({
  view: z.enum(['all', 'subscriptions']).default('all'),
  instance: z.string().min(1).max(512).optional(),
  q: z.string().trim().max(200).default(''),
  region: z.string().max(100).default(''),
  protocol: z.string().max(100).default(''),
  cursor: z.string().max(8192).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

export function parseNodeBrowserQuery(input: Record<string, string>) {
  const result = querySchema.safeParse(input)
  if (!result.success) throw apiError(400, 'INVALID_INPUT', '节点筛选参数无效')
  const { cursor, ...query } = result.data
  if (cursor === undefined) return { ...query, after: undefined }
  try {
    return { ...query, after: cursorSchema.parse(JSON.parse(cursor)) }
  } catch {
    throw apiError(400, 'INVALID_INPUT', '节点分页参数无效')
  }
}

type Entitlement = Pick<Awaited<ReturnType<EntitlementResolver['resolve']>>, 'effectivePlans' | 'nodes' | 'nodeIdsByInstance'>
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const compareKey = ([name, id]: [string, string], [otherName, otherId]: [string, string]) =>
  compare(name, otherName) || compare(id, otherId)

export function projectNodeBrowser({ effectivePlans, nodes, nodeIdsByInstance }: Entitlement,
  { view, instance, q, protocol, region, after, limit }: ReturnType<typeof parseNodeBrowserQuery>, username = '') {
  // 节点页的订阅展示名同样按 套餐名称.用户名 规则显示。
  const plans = effectivePlans.map(plan => ({ id: plan.instance_id, name: subscriptionDisplayName(plan.id, username) }))
    .sort((a, b) => compareKey([a.name, a.id], [b.name, b.id]))
  if (instance && !plans.some(plan => plan.id === instance)) throw subscriptionNotFound()
  const needle = q.toLowerCase()
  const matches = nodes.filter(node => node.displayName.toLowerCase().includes(needle)
    && (!region || node.regionLabel === region) && (!protocol || node.protocol === protocol))
  const matchingIds = new Set(matches.map(node => node.id))
  const regions = [...new Set(nodes.flatMap(node => node.regionLabel ? [node.regionLabel] : []))].sort()
  const protocols = [...new Set(nodes.map(node => node.protocol))].sort()
  const groups = plans.map(plan => {
    let count = 0
    for (const nodeId of nodeIdsByInstance.get(plan.id) ?? []) {
      if (matchingIds.has(nodeId)) count++
    }
    return { ...plan, count }
  })
  const scopedIds = instance ? nodeIdsByInstance.get(instance) : undefined
  const scope = instance ? matches.filter(node => scopedIds?.has(node.id)) : matches
  const key = (node: Entitlement['nodes'][number]): [string, string] => [node.displayName, node.id]
  const page = view === 'subscriptions' && !instance ? [] : scope
    .filter(node => !after || compareKey(key(node), after) > 0)
    .sort((a, b) => compareKey(key(a), key(b))).slice(0, limit + 1)
  const nextCursor = page.length > limit ? JSON.stringify(key(page[limit - 1])) : null
  const rows = page.slice(0, limit).map(({ id, displayName, protocol, regionLabel }) => ({
    id, name: displayName, protocol, regionLabel: regionLabel ?? null,
    subscriptions: plans.filter(plan => nodeIdsByInstance.get(plan.id)?.has(id)),
  }))
  return {
    hasActiveSubscription: plans.length > 0,
    total: nodes.length,
    matched: scope.length,
    protocols, regions,
    groups: view === 'subscriptions' && !instance ? groups : [],
    nodes: rows,
    nextCursor,
  }
}
