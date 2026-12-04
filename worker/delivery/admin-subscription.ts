import type { DataEnv } from '../db/module-switch.js'
import { DomainService } from '../domains/domain-service.js'
import { activationAllowed } from '../plans/activation-state.js'
import { planUserEnabled, readPlanUser } from '../plans/entitlements.js'
import { readPlanSummary } from '../plans/me.js'
import { resolveForApi } from '../plans/resolve-api.js'
import { listActiveTokens } from '../plans/service.js'
import { maskSubscriptionUrl } from '../plans/admin-runtime.js'
import { revealPlanToken } from '../plans/tokens.js'
import { apiError } from '../platform/api-error.js'
import { readUserFetchSummary } from './fetch-stats.js'
import { listPlans, subscriptionPlanState } from './plans.js'
import { clientIdSchema } from './schema.js'
import { listAllSubscriptions } from './service.js'
import { renderResolvedSubscription } from './compiler.js'
import { readUserAccess, requireUnifiedSubscription, subscriptionNotFound, unifiedOperationsEnabled } from './user-access.js'

const iso = (date: number | null) => date === null ? null : new Date(date).toISOString()

function pageNumber(value: string | number | undefined, fallback: number, max?: number) {
  const parsed = typeof value === 'number' ? value : Number.parseInt(value ?? '', 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return max ? Math.min(parsed, max) : parsed
}

export async function listAdminSubscriptions(env: DataEnv, query: { page?: string | number; pageSize?: string | number }, redact: boolean) {
  // The panel list is not behind the unified-subscription gate. Keep that response.
  const [subscriptions, plans] = await Promise.all([listAllSubscriptions(env), listPlans(env.DB)])
  const plansById = new Map(plans.map(plan => [plan.id, plan]))
  const now = Date.now()
  const view = (sub: Awaited<ReturnType<typeof listAllSubscriptions>>[number]) => {
    const plan = sub.planId ? plansById.get(sub.planId) ?? null : null
    return {
      id: sub.id,
      userId: sub.userId,
      name: sub.name,
      groupIds: sub.groupIds,
      tokenPrefix: redact ? '••••••••' : sub.tokenPrefix,
      enabled: sub.enabled,
      defaultClient: sub.defaultClient,
      revision: sub.revision,
      startsAt: sub.startsAt,
      expiresAt: sub.expiresAt,
      createdAt: sub.createdAt,
      updatedAt: sub.updatedAt,
      planId: sub.planId ?? null,
      planName: plan?.name ?? null,
      planState: subscriptionPlanState(sub, plan, now),
      trafficGb: sub.trafficGb ?? 0,
      speedLimitMbps: sub.speedLimitMbps ?? 0,
      deviceLimit: sub.deviceLimit ?? 0,
      directNodeCount: sub.nodeIds?.length ?? 0,
      nodeIds: sub.nodeIds,
      templateVersionId: sub.templateVersionId,
      entitlementTemplateName: sub.entitlementTemplateName,
      entitlementVersionNumber: sub.entitlementVersionNumber,
    }
  }
  if (query.page === undefined && query.pageSize === undefined) return { subscriptions: subscriptions.map(view) }
  const page = pageNumber(query.page, 1)
  const pageSize = pageNumber(query.pageSize, 20, 100)
  return {
    subscriptions: subscriptions.slice((page - 1) * pageSize, page * pageSize).map(view),
    total: subscriptions.length,
    page,
    pageSize,
  }
}

async function resolveAdminSubscription(db: D1Database, userId: string, now: number) {
  const user = await readPlanUser(db, userId)
  if (!planUserEnabled(user)) throw subscriptionNotFound()
  const [summary, entitlement, timeline] = await Promise.all([
    readPlanSummary(db, userId, now),
    resolveForApi(db, user, null, now),
    db.prepare(`SELECT
      min(CASE WHEN i.starts_at>?1 THEN i.starts_at END) AS nextStart,
      max(CASE WHEN i.starts_at<=?1 THEN i.expires_at END) AS latestExpiry
      FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
      WHERE i.user_id=?2 AND i.status='active' AND p.enabled=1 AND ${activationAllowed('i.id')}
        AND (i.expires_at IS NULL OR i.expires_at>max(i.starts_at, ?1))
        AND (p.owner_user_id IS NULL OR p.owner_user_id=i.user_id)`)
      .bind(now, userId).first<{ nextStart: number | null; latestExpiry: number | null }>(),
  ])
  return { summary, entitlement, timeline }
}

export async function readAdminSubscriptionSummary(env: DataEnv, userId: string, redact: boolean) {
  await requireUnifiedSubscription(env.DB)
  const db = env.DB
  const now = Date.now()
  const { summary, entitlement, timeline } = await resolveAdminSubscription(db, userId, now)
  const [tokens, logs] = await Promise.all([
    unifiedOperationsEnabled(db).then(enabled => enabled ? listActiveTokens(db, userId) : []),
    db.prepare(`SELECT id, action, created_at AS createdAt FROM audit_logs
      WHERE target_type='user' AND target_id=? ORDER BY created_at DESC, id DESC LIMIT 50`)
      .bind(userId).all<{ id: string; action: string; createdAt: string }>(),
  ])
  const aggregate = tokens.find(token => token.scope === 'aggregate')
  const token = aggregate ? await revealPlanToken(env, aggregate) : null
  const subscriptionUrl = token ? await new DomainService(db).buildUnifiedSubscriptionUrl(token) : null
  return {
    expiresAt: iso(summary.validUntil), permanent: summary.hasPermanentActivePlan,
    status: summary.accessStatus, effectiveBindingCount: summary.active,
    latestExpiresAt: iso(timeline?.latestExpiry ?? null), lastExpiredAt: iso(summary.lastExpiredAt),
    nodes: entitlement.nodes.map(node => ({ name: node.displayName, protocol: node.protocol })),
    subscriptionUrl: redact ? maskSubscriptionUrl(subscriptionUrl) : subscriptionUrl,
    tokenRevision: (await readUserAccess(db, { userId }))?.revision ?? null,
    logs: logs.results,
  }
}

export async function readAdminSubscriptionPreview(env: DataEnv, userId: string, client: string) {
  await requireUnifiedSubscription(env.DB)
  const parsed = clientIdSchema.safeParse(client)
  if (!parsed.success) throw apiError(400, 'SUBSCRIPTION_CLIENT_NOT_FOUND', '订阅格式不存在')
  const now = Date.now()
  const { summary, entitlement: { catalog, nodes }, timeline } = await resolveAdminSubscription(env.DB, userId, now)
  const nextTransition = Math.min(timeline?.nextStart ?? Infinity, summary.nextExpiryAt ?? Infinity)
  const output = await renderResolvedSubscription(env, { id: null, revision: 1 }, parsed.data,
    { catalog, nodes, speed: 0, zeroNodeReason: nodes.length ? null : 'noEnabledNodes' }, new Date(now).toISOString())
  return {
    status: summary.accessStatus, expiresAt: iso(summary.validUntil), permanent: summary.hasPermanentActivePlan,
    nextTransitionAt: Number.isFinite(nextTransition) ? iso(nextTransition) : null,
    nodeCount: nodes.length, outputNodes: output.outputNodes, diagnostics: [] as unknown[],
    rendererDiagnostics: output.diagnostics,
  }
}

export async function readAdminSubscriptionFetchStats(env: DataEnv, userId: string) {
  await requireUnifiedSubscription(env.DB)
  if (!await readUserAccess(env.DB, { userId })) throw subscriptionNotFound()
  return { fetches: await readUserFetchSummary(env.DATA, userId, []), measuredTraffic: null }
}
