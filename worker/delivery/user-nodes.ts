import { Hono } from 'hono'
import type { AppEnv } from '../app-env.js'
import type { RegionLabel } from '../catalog/node-rules.js'
import { EntitlementResolver, planUserEnabled, readPlanUser } from '../plans/entitlements.js'
import { requireUnifiedSubscription, subscriptionNotFound } from './user-access.js'
import { requireUserPageEnabled } from '../system/user-settings.js'
import { subscriptionDisplayName } from './subscription-naming.js'

export type UserNodeRef = {
  id: string
  name: string
}

export type UserNodeDto = {
  id: string
  name: string
  protocol: string | null
  regionLabel: RegionLabel | null
  subscriptions: UserNodeRef[]
}

type Entitlement = Pick<
  Awaited<ReturnType<EntitlementResolver['resolve']>>,
  'effectivePlans' | 'nodes' | 'nodeIdsByInstance'
>

// The node list is exactly what subscription generation would deliver:
// member-mode plans, legacy group plans, snapshots and direct nodes all
// resolve through EntitlementResolver, including outbound rename.
export function projectUserNodes(
  { effectivePlans, nodes, nodeIdsByInstance }: Entitlement,
  username = '',
): UserNodeDto[] {
  const plans = effectivePlans.map(plan => ({
    id: plan.instance_id,
    name: subscriptionDisplayName(plan.id, username),
  }))
  return nodes
    .map(node => ({
      id: node.id,
      name: node.displayName,
      protocol: node.protocol ? node.protocol : null,
      regionLabel: node.regionLabel ?? null,
      subscriptions: plans.filter(plan => nodeIdsByInstance.get(plan.id)?.has(node.id)),
    }))
    .sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans') || left.id.localeCompare(right.id))
}

// Copied from the admin users list (worker/accounts/admin-routes.ts) so every
// paginated list shares one parameter contract: page defaults to 1 and
// pageSize defaults to 20, clamped to 100.
const parsePagination = (query: Record<string, string | undefined>): { page: number, pageSize: number } => {
  const page = Number.parseInt(query.page ?? '', 10)
  const pageSize = Number.parseInt(query.pageSize ?? '', 10)
  return {
    page: Number.isFinite(page) && page > 0 ? page : 1,
    pageSize: Number.isFinite(pageSize) && pageSize > 0 ? Math.min(pageSize, 100) : 20,
  }
}

export type UserNodeFilters = {
  query: string | null
  subscriptionId: string | null
  region: string | null
}

const parseUserNodeFilters = (query: Record<string, string | undefined>): UserNodeFilters => {
  const needle = query.q?.trim().toLowerCase()
  return {
    query: needle ? needle : null,
    subscriptionId: query.subscriptionId && query.subscriptionId !== 'all' ? query.subscriptionId : null,
    region: query.region && query.region !== 'all' ? query.region : null,
  }
}

export function filterUserNodes(nodes: readonly UserNodeDto[], filters: UserNodeFilters): UserNodeDto[] {
  return nodes.filter((node) => {
    if (filters.query !== null && !node.name.toLowerCase().includes(filters.query)) return false
    if (filters.subscriptionId !== null && !node.subscriptions.some((item) => item.id === filters.subscriptionId)) return false
    if (filters.region !== null && node.regionLabel !== filters.region) return false
    return true
  })
}

const regionNames: Record<string, string> = {
  jp: '日本', sg: '新加坡', us: '美国', tw: '台湾', hk: '香港', eu: '欧洲', apac: '亚太', other: '其他',
}

function regionOptions(nodes: readonly UserNodeDto[]): UserNodeRef[] {
  const seen = new Map<string, string>()
  for (const node of nodes) {
    if (node.regionLabel && !seen.has(node.regionLabel)) {
      seen.set(node.regionLabel, regionNames[node.regionLabel] ?? node.regionLabel)
    }
  }
  return [...seen].map(([id, name]) => ({ id, name }))
}

function subscriptionOptions(nodes: readonly UserNodeDto[]): UserNodeRef[] {
  const refs = new Map<string, string>()
  for (const node of nodes) {
    for (const item of node.subscriptions) {
      if (!refs.has(item.id)) refs.set(item.id, item.name)
    }
  }
  return [...refs].map(([id, name]) => ({ id, name }))
}

const hasUserNodeParams = (query: Record<string, string | undefined>): boolean =>
  ['page', 'pageSize', 'q', 'subscriptionId', 'region'].some((key) => query[key] !== undefined)

export const userNodeRoutes = new Hono<AppEnv>()

userNodeRoutes.get('/', async (c) => {
  await requireUserPageEnabled(c.env.DB, 'user_settings.nodes.page_enabled')
  await requireUnifiedSubscription(c.env.DB, true)
  const user = await readPlanUser(c.env.DB, c.get('principal').id)
  if (!planUserEnabled(user)) throw subscriptionNotFound()
  const entitlement = await new EntitlementResolver(c.env.DB).resolve(user, null, Date.now(), undefined, true)
  const nodes = projectUserNodes(entitlement, user.username)
  const query = c.req.query()
  if (!hasUserNodeParams(query)) return c.json({ nodes })
  const { page, pageSize } = parsePagination(query)
  const filtered = filterUserNodes(nodes, parseUserNodeFilters(query))
  return c.json({
    nodes: filtered.slice((page - 1) * pageSize, page * pageSize),
    total: filtered.length,
    page,
    pageSize,
    subscriptionOptions: subscriptionOptions(nodes),
    regionOptions: regionOptions(nodes),
    hasActiveSubscription: entitlement.effectivePlans.length > 0,
  })
})
