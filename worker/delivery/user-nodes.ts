import { Hono } from 'hono'
import type { AppEnv } from '../app-env.js'
import { resolveGroupNodes } from '../catalog/groups.js'
import type { CatalogSnapshot, Group, Node } from '../catalog/schema.js'
import { subscriptionRowStatus } from './expiry.js'
import { readArtifactCatalog } from './artifacts.js'
import { planUserEnabled, readPlanUser } from '../plans/entitlements.js'
import { requireUnifiedSubscription } from './user-access.js'
import { requireUserPageEnabled } from '../system/user-settings.js'
import { selectedNodes } from './compiler.js'
import { subscriptionDisplayName } from './subscription-naming.js'
import { planMetadata } from './plans.js'

export type UserNodeRef = {
  id: string
  name: string
}

export type UserNodeDto = {
  id: string
  name: string
  protocol: string | null
  groups: UserNodeRef[]
  subscriptions: UserNodeRef[]
}

export type UserNodeSubscription = {
  id: string
  userId: string | null
  name: string
  groupIds: readonly string[]
  nodeIds?: readonly string[]
  enabled: boolean
  startsAt: number | null
  expiresAt: number | null
  createdAt: string
}

// Groups have no enabled field in the catalog schema. A missing group is
// skipped. enabled === false is honored only if a payload carries it.
// Membership matches subscription compilation via resolveGroupNodes.
function groupIsActive(group: Group): boolean {
  const enabled = (group as { enabled?: unknown }).enabled
  return enabled !== false
}

function protocolOf(node: Node): string | null {
  return node.protocol ? node.protocol : null
}

function pushRef(list: UserNodeRef[], ref: UserNodeRef): void {
  if (!list.some((item) => item.id === ref.id)) list.push(ref)
}

export function collectUserNodes(
  subscriptions: readonly UserNodeSubscription[],
  catalog: CatalogSnapshot,
  userId: string,
  now = Date.now(),
): UserNodeDto[] {
  const groupsById = new Map(catalog.groups.map((group) => [group.id, group]))
  const merged = new Map<string, UserNodeDto>()

  const enabledNodes = new Map(catalog.nodes.filter((node) => node.enabled).map((node) => [node.id, node]))
  function addNode(node: Node, subscription: UserNodeSubscription, group?: Group) {
    const current = merged.get(node.id) ?? {
      id: node.id,
      name: node.displayName,
      protocol: protocolOf(node),
      groups: [],
      subscriptions: [],
    }
    if (group) pushRef(current.groups, { id: group.id, name: group.name })
    pushRef(current.subscriptions, { id: subscription.id, name: subscription.name })
    merged.set(node.id, current)
  }

  for (const subscription of subscriptions) {
    if (subscription.userId !== userId || subscriptionRowStatus(subscription, now)) continue
    for (const groupId of subscription.groupIds) {
      const group = groupsById.get(groupId)
      if (!group || !groupIsActive(group)) continue
      for (const node of resolveGroupNodes(catalog, group.id)) addNode(node, subscription, group)
    }
    for (const id of subscription.nodeIds ?? []) {
      const node = enabledNodes.get(id)
      if (node) addNode(node, subscription)
    }
  }

  return [...merged.values()].sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans') || left.id.localeCompare(right.id))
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
  groupId: string | null
}

const parseUserNodeFilters = (query: Record<string, string | undefined>): UserNodeFilters => {
  const needle = query.q?.trim().toLowerCase()
  return {
    query: needle ? needle : null,
    subscriptionId: query.subscriptionId && query.subscriptionId !== 'all' ? query.subscriptionId : null,
    groupId: query.groupId && query.groupId !== 'all' ? query.groupId : null,
  }
}

// Same matching the "我的节点" page applied client-side before pagination:
// a case-insensitive name substring plus exact subscription/group membership.
export function filterUserNodes(nodes: readonly UserNodeDto[], filters: UserNodeFilters): UserNodeDto[] {
  return nodes.filter((node) => {
    if (filters.query !== null && !node.name.toLowerCase().includes(filters.query)) return false
    if (filters.subscriptionId !== null && !node.subscriptions.some((item) => item.id === filters.subscriptionId)) return false
    if (filters.groupId !== null && !node.groups.some((item) => item.id === filters.groupId)) return false
    return true
  })
}

function uniqueNodeRefs(nodes: readonly UserNodeDto[], key: 'groups' | 'subscriptions'): UserNodeRef[] {
  const refs = new Map<string, string>()
  for (const node of nodes) {
    for (const item of node[key]) {
      if (!refs.has(item.id)) refs.set(item.id, item.name)
    }
  }
  return [...refs].map(([id, name]) => ({ id, name }))
}

const hasUserNodeParams = (query: Record<string, string | undefined>): boolean =>
  ['page', 'pageSize', 'q', 'subscriptionId', 'groupId'].some((key) => query[key] !== undefined)

export const userNodeRoutes = new Hono<AppEnv>()

userNodeRoutes.get('/', async (c) => {
  await requireUserPageEnabled(c.env.DB, 'user_settings.nodes.page_enabled')
  await requireUnifiedSubscription(c.env.DB, true)
  const userId = c.get('principal').id
  const now = Date.now()
  const db = c.env.DB
  const [catalog, user] = await Promise.all([readArtifactCatalog(c.env), readPlanUser(db, userId)])
  // paths 仅在用户可用时非空，username 为空时订阅名退回套餐名称。
  const username = user?.username ?? ''
  const paths = planUserEnabled(user) ? (await db.prepare(`SELECT i.id, p.name, p.remark, g.id AS group_id
    FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
    LEFT JOIN plan_node_groups pg ON pg.plan_id=p.id
    LEFT JOIN groups g ON g.id=pg.group_id AND g.enabled=1
    WHERE i.user_id=? AND (p.owner_user_id IS NULL OR p.owner_user_id=i.user_id)
      AND p.enabled=1 AND p.archived_at IS NULL AND i.status='active'
      AND i.starts_at<=? AND (i.expires_at IS NULL OR i.expires_at>?)
    ORDER BY i.id, pg.group_id`).bind(userId, now, now)
    .all<{ id: string; name: string; remark: string | null; group_id: string | null }>()).results : []
  const nodes: UserNodeDto[] = []
  const byId = new Map<string, UserNodeDto>()
  const groups = new Map(catalog.groups.map(group => [group.id, group]))
  const addNode = (node: Node, subscription: UserNodeRef, group?: Group) => {
    let item = byId.get(node.id)
    if (!item) {
      item = { id: node.id, name: node.displayName, protocol: protocolOf(node), groups: [], subscriptions: [] }
      byId.set(node.id, item)
      nodes.push(item)
    }
    pushRef(item.subscriptions, subscription)
    if (group) pushRef(item.groups, { id: group.id, name: group.name })
  }
  const seen = new Set<string>()
  for (const path of paths) {
    // 节点页的订阅引用按 套餐名称.用户名 规则显示。
    const subscription = { id: path.id, name: subscriptionDisplayName(path.name, username) }
    const group = path.group_id ? groups.get(path.group_id) : undefined
    if (group) {
      for (const node of resolveGroupNodes(catalog, group.id)) {
        if (node.enabled) addNode(node, subscription, group)
      }
    }
    if (seen.has(path.id)) continue
    seen.add(path.id)
    const nodeIds = planMetadata(path.remark).direct_node_ids
    if (Array.isArray(nodeIds)) {
      for (const node of selectedNodes(catalog, { groupIds: [], nodeIds })) addNode(node, subscription)
    }
  }
  nodes.sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans') || left.id.localeCompare(right.id))
  const query = c.req.query()
  if (!hasUserNodeParams(query)) return c.json({ nodes })
  const { page, pageSize } = parsePagination(query)
  const filtered = filterUserNodes(nodes, parseUserNodeFilters(query))
  return c.json({
    nodes: filtered.slice((page - 1) * pageSize, page * pageSize),
    total: filtered.length,
    page,
    pageSize,
    subscriptionOptions: uniqueNodeRefs(nodes, 'subscriptions'),
    groupOptions: uniqueNodeRefs(nodes, 'groups'),
    hasActiveSubscription: paths.length > 0,
  })
})
