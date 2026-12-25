import { activationAllowed, activationView, type ActivationFields } from './activation-state.js'
import { emptyCatalogSnapshot } from '../catalog/schema.js'
import { readCatalogFromD1, readGroupMembership } from '../catalog/d1-repository.js'
import { resolveGroupCandidates } from '../catalog/groups.js'
import { applyRenameRule, parseRenameRule } from '../catalog/node-rules.js'
import { selectedNodes } from '../delivery/compiler.js'
import { subscriptionWindowStatus } from '../delivery/expiry.js'
import type { UserPlanRow } from './repository.js'

export type PlanUser = { id: string; username: string; enabled: number; deleted_at: string | null }
export type PlanInstance = UserPlanRow & ActivationFields & { name: string; plan_enabled: number }

export function readPlanUser(db: D1Database, id: string) {
  return db.prepare('SELECT id, username, enabled, deleted_at FROM users WHERE id=?').bind(id).first<PlanUser>()
}

export function planUserEnabled(user: PlanUser | null): user is PlanUser {
  return user !== null && user.enabled === 1 && user.deleted_at === null
}

export function instanceDisplayStatus(instance: PlanInstance, now: number) {
  if (instance.status === 'revoked') return 'revoked'
  if (!instance.plan_enabled) return 'plan_disabled'
  const window = subscriptionWindowStatus({ startsAt: instance.starts_at, expiresAt: instance.expires_at,
    createdAt: instance.created_at }, now)
  const activation = activationView(instance, now).activationStatus
  if (activation === 'activationExpired') return 'expired'
  if (window === 'expired') return window
  if (instance.status === 'paused') return 'paused'
  return activation === 'pending' ? 'pending' : window ?? 'active'
}

export const instanceStatuses = ['pending', 'active', 'paused', 'expired', 'revoked', 'plan_disabled'] as const
export type InstanceStatus = typeof instanceStatuses[number]
type InstancePage = { limit: number; offset: number; search?: string; status?: InstanceStatus }

const instanceJoin = `FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
  LEFT JOIN p5_instance_activations a ON a.instance_id=i.id
  WHERE (p.owner_user_id IS NULL OR p.owner_user_id=i.user_id)`
const ownedInstances = `${instanceJoin} AND i.user_id=?`

// Search, status filter and page binds shared by the list and count queries so
// the reported total always matches the filtered set.
const instanceFilters = `AND (? IS NULL OR instr(lower(p.name), lower(?))>0 OR instr(lower(i.user_id), lower(?))>0
      OR instr(lower(coalesce(i.remark, '')), lower(?))>0)
    AND (? IS NULL OR ?=CASE
      WHEN i.status='revoked' THEN 'revoked' WHEN p.enabled=0 THEN 'plan_disabled'
      WHEN i.expires_at<=? OR (a.activated_at IS NULL AND a.deadline_at<=?) THEN 'expired' WHEN i.status='paused' THEN 'paused'
      WHEN i.starts_at>? OR (a.deadline_at IS NOT NULL AND a.activated_at IS NULL) THEN 'pending' ELSE 'active' END)`

function instanceFilterBinds(search: string | null, status: InstanceStatus | undefined, now: number) {
  return [search, search, search, search, status ?? null, status ?? null, now, now, now] as const
}

export async function listInstances(db: D1Database, by: { userId: string } | { planId: string },
  page: InstancePage, now = Date.now()) {
  const rows = await db.prepare(`SELECT i.*, p.name, p.enabled AS plan_enabled,a.deadline_at,a.activated_at,a.redemption_id AS activation_redemption_id ${instanceJoin}
    AND ${'userId' in by ? 'i.user_id' : 'i.plan_id'}=?
    ${instanceFilters}
    ORDER BY i.id LIMIT ? OFFSET ?`)
    .bind('userId' in by ? by.userId : by.planId, ...instanceFilterBinds(page.search ?? null, page.status, now), page.limit, page.offset)
    .all<PlanInstance>()
  return rows.results
}

export async function countInstances(db: D1Database, by: { userId: string } | { planId: string },
  page: Pick<InstancePage, 'search' | 'status'>, now = Date.now()) {
  const row = await db.prepare(`SELECT count(*) AS count ${instanceJoin}
    AND ${'userId' in by ? 'i.user_id' : 'i.plan_id'}=?
    ${instanceFilters}`)
    .bind('userId' in by ? by.userId : by.planId, ...instanceFilterBinds(page.search ?? null, page.status, now))
    .first<number>('count')
  return row ?? 0
}

type EffectivePlan = { instance_id: string; kind: 'plan'; id: string; expires_at: number | null; plan_id: string }
type Path = { instance_id: string; kind: 'group' | 'node' | 'member'; id: string; plan_id: string | null } | EffectivePlan
const effectivePaths = `
  WITH effective AS (
    SELECT i.id, i.plan_id, p.remark, i.p5_snapshot_id, s.config_json, i.expires_at, p.name
    FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
    LEFT JOIN p5_plan_snapshots s ON s.id=i.p5_snapshot_id AND s.plan_id=i.plan_id
    WHERE (p.owner_user_id IS NULL OR p.owner_user_id=i.user_id) AND i.user_id=?
    AND (i.p5_snapshot_id IS NULL OR s.id IS NOT NULL)
    AND EXISTS (SELECT 1 FROM users u WHERE u.id=i.user_id AND u.enabled=1 AND u.deleted_at IS NULL)
    AND (? IS NULL OR i.id=?) AND p.enabled=1 AND i.status='active'
    AND ${activationAllowed('i.id')} AND i.starts_at<=? AND (i.expires_at IS NULL OR i.expires_at>?)
    AND (?=0 OR EXISTS (SELECT 1 FROM p5_instance_activations a WHERE a.instance_id=i.id AND a.activated_at IS NOT NULL))
    AND (? IS NULL OR i.plan_id=? OR json_extract(s.config_json,'$.templateId')=?)
  )
  SELECT e.id AS instance_id, 'group' AS kind, g.id, NULL AS expires_at, e.plan_id
  FROM effective e JOIN plan_node_groups pg ON pg.plan_id=e.plan_id
  JOIN groups g ON g.id=pg.group_id AND g.enabled=1 WHERE e.p5_snapshot_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM plan_node_members m WHERE m.plan_id=e.plan_id)
    AND NOT EXISTS (SELECT 1 FROM plan_source_rules r WHERE r.plan_id=e.plan_id)
  UNION
  SELECT e.id, 'member', m.node_id, NULL, e.plan_id
  FROM effective e JOIN plan_node_members m ON m.plan_id=e.plan_id AND m.relation='included'
  JOIN nodes n ON n.id=m.node_id AND n.enabled=1 WHERE e.p5_snapshot_id IS NULL
  UNION
  SELECT e.id, 'group', g.id, NULL, NULL FROM effective e JOIN json_each(e.config_json, '$.groupIds') j
  JOIN groups g ON g.id=j.value AND g.enabled=1 WHERE j.type='text'
  UNION
  SELECT e.id, 'node', n.id, NULL, NULL FROM effective e
  JOIN json_each(CASE WHEN e.p5_snapshot_id IS NOT NULL THEN json_extract(e.config_json, '$.nodeIds')
    WHEN json_valid(e.remark) THEN json_extract(e.remark, '$.direct_node_ids') END) j
  JOIN nodes n ON n.id=j.value AND n.enabled=1 WHERE j.type='text'
  UNION ALL
  SELECT id, 'plan', name, expires_at, plan_id FROM effective WHERE ?=1
`

export class EntitlementNotFound extends Error {}

export class EntitlementResolver {
  private readonly db: D1Database

  constructor(db: D1Database) {
    this.db = db
  }

  private async readPaths(userId: string, instanceId: string | null, now: number,
    shareScope?: { templateId: string | null }, includePlanSnapshots = false) {
    const { results } = await this.db.prepare(effectivePaths)
      .bind(userId, instanceId, instanceId, now, now, Number(shareScope !== undefined),
        shareScope?.templateId ?? null, shareScope?.templateId ?? null, shareScope?.templateId ?? null, Number(includePlanSnapshots)).all<Path>()
    return results
  }

  async countNodes(user: PlanUser, now: number): Promise<number> {
    if (!planUserEnabled(user)) throw new EntitlementNotFound()
    const paths = await this.readPaths(user.id, null, now)
    const groupIds = new Set<string>()
    const nodeIds = new Set<string>()
    for (const path of paths) {
      if (path.kind === 'group') groupIds.add(path.id)
      if (path.kind === 'node' || path.kind === 'member') nodeIds.add(path.id)
    }
    if (groupIds.size > 0) {
      const membership = await readGroupMembership(this.db, [...groupIds])
      for (const group of membership.groups) {
        for (const node of resolveGroupCandidates(membership, group)) nodeIds.add(node.id)
      }
    }
    return nodeIds.size
  }

  async resolve(user: PlanUser, instanceId: string | null, now: number,
    shareScope?: { templateId: string | null }, includePlanSnapshots = false) {
    if (!planUserEnabled(user)) throw new EntitlementNotFound()
    if (instanceId !== null) {
      const instance = await this.db.prepare(`SELECT i.status ${ownedInstances} AND i.id=?`)
        .bind(user.id, instanceId).first<{ status: UserPlanRow['status'] }>()
      if (!instance) throw new EntitlementNotFound()
    }
    // Group rules include JS regular expressions and source eligibility. Resolve
    // each distinct referenced group once using the canonical catalog matcher.
    const paths = await this.readPaths(user.id, instanceId, now, shareScope, includePlanSnapshots)
    const catalog = paths.some(path => path.kind !== 'plan') ? await readCatalogFromD1(this.db) : emptyCatalogSnapshot()
    const enabled = new Map(catalog.nodes.filter(node => node.enabled).map(node => [node.id, node]))
    const groupIds = new Map<string, string[]>()
    const byInstance = new Map<string, Set<string>>()
    const ids = new Set<string>()
    const planByNode = new Map<string, string>()
    const effectivePlans: EffectivePlan[] = []
    for (const path of paths) {
      if (path.kind === 'plan') {
        effectivePlans.push(path)
        continue
      }
      let pathIds = groupIds.get(path.id)
      if (path.kind === 'node' || path.kind === 'member') pathIds = enabled.has(path.id) ? [path.id] : []
      else if (!pathIds) {
        pathIds = selectedNodes(catalog, { groupIds: [path.id] }).map(node => node.id)
        groupIds.set(path.id, pathIds)
      }
      const instanceIds = byInstance.get(path.instance_id) ?? new Set<string>()
      byInstance.set(path.instance_id, instanceIds)
      for (const id of pathIds) {
        instanceIds.add(id)
        ids.add(id)
        if (path.plan_id && !planByNode.has(id)) planByNode.set(id, path.plan_id)
      }
    }
    // Outbound rename is render-time only: stored node names never change.
    const renameByPlan = new Map<string, { name: string; rule: ReturnType<typeof parseRenameRule> }>()
    const planIds = [...new Set(planByNode.values())]
    if (planIds.length) {
      const { results } = await this.db.prepare(
        `SELECT id, name, outbound_rename FROM plan_definitions
         WHERE id IN (SELECT value FROM json_each(?)) AND outbound_rename IS NOT NULL`,
      ).bind(JSON.stringify(planIds)).all<{ id: string; name: string; outbound_rename: string }>()
      for (const row of results) {
        renameByPlan.set(row.id, { name: row.name, rule: parseRenameRule(row.outbound_rename) })
      }
    }
    const nodes = [...ids].sort().map(id => {
      const node = enabled.get(id)!
      const rename = renameByPlan.get(planByNode.get(id) ?? '')
      if (!rename?.rule) return node
      return { ...node, displayName: applyRenameRule(node.displayName, rename.rule, { plan: rename.name }) }
    })
    return {
      catalog, effectivePlans, nodeIdsByInstance: byInstance, nodes,
      nodeCounts: new Map([...byInstance].map(([id, nodes]) => [id, nodes.size])),
    }
  }
}
