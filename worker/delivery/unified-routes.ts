import { parseNodeBrowserQuery, projectNodeBrowser } from '../plans/node-browser.js'
import { trackSubscription } from '../activity/subscription.js'
import type { ActivityEvent } from '../activity/events.js'
import { readMemberAttribution, readMemberScope } from '../plans/memberships.js'
import { activationAllowed } from '../plans/activation-state.js'
import { instanceDisplayStatus, planUserEnabled, readPlanUser } from '../plans/entitlements.js'
import { readPlanSummary } from '../plans/me.js'
import { resolveForApi } from '../plans/routes.js'
import { changeToken, listActiveTokens, readOwnedInstance } from '../plans/service.js'
import { planStorageAvailable, readAliasTarget, readPlanToken, revealPlanToken } from '../plans/tokens.js'
import { ownsPlanInstances, readPlanSubscriptionSummary } from '../plans/subscription-summary.js'
import { tokenPattern } from './subscription-token.js'
import { readShare, readShareSettings } from '../shares/repository.js'
import { noteSubscriptionFetch, readUserFetchSummary, stageSubscriptionFetch } from './fetch-stats.js'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { requireAuth } from '../accounts/auth.js'
import { listEnabledPlatforms, resolveSubscriptionClient } from '../domains/service.js'
import { DomainService } from '../domains/domain-service.js'
import { apiError, ApiError } from '../platform/api-error.js'
import { hashToken } from '../platform/crypto.js'
import { readJson } from '../platform/http.js'
import { clientAliases, clientFromUserAgent } from './public-client.js'
import { bindingInput, mutateBinding, planBinding, readBindingRevision, readBindings, replaceInput, type Binding, type BindingChange } from './bindings.js'
import { renderResolvedSubscription } from './compiler.js'
import { entitlementTemplateRoutes } from './entitlement-template-routes.js'
import { createEntitlementTemplate, templateInputSchema } from './entitlement-templates.js'
import { allowSubscriptionFetch } from './public-rate-limit.js'
import { listPlans, subscriptionPlanState } from './plans.js'
import { clientIdSchema } from './schema.js'
import { listAllSubscriptions } from './service.js'
import { enforceUnifiedOutputLimit } from './unified-artifacts.js'
import { accountAvailable, bindingConflict, readUserAccess, requireUnifiedSubscription, subscriptionNotFound, unifiedOperationsEnabled } from './user-access.js'

const resetInput = z.strictObject({ expectedRevision: z.number().int().positive() })
const removeInput = resetInput.extend({ requestId: z.string().min(1).max(128) })

const iso = (date: number | null) => date === null ? null : new Date(date).toISOString()

function bindingView(row: Binding) {
  return {
    templateId: row.template_id, status: row.status, revision: row.revision,
    startsAt: iso(row.starts_at), expiresAt: iso(row.expires_at),
  }
}

function changesView(changes: BindingChange[]) {
  return changes.map(({ before, after }) => ({
    before: before ? bindingView(before) : null,
    after: bindingView(after),
  }))
}

async function privateResponse(c: Context<AppEnv>, next: () => Promise<void>, publicAccess = false, signedIn = false) {
  c.header('Cache-Control', 'private, no-store')
  c.header('Referrer-Policy', 'no-referrer')
  try {
    await requireUnifiedSubscription(c.env.DB, publicAccess)
  } catch (error) {
    if (signedIn && error instanceof ApiError && error.status === 404) {
      throw apiError(404, 'UNIFIED_SUBSCRIPTION_DISABLED', '统一订阅暂未开放')
    }
    throw error
  }
  await next()
}

export const unifiedUserRoutes = new Hono<AppEnv>()
unifiedUserRoutes.use('*', requireAuth, (c, next) => privateResponse(c, next, true, true))

unifiedUserRoutes.get('/', async c => {
  const userId = c.get('principal').id
  const [summary, enabledFormats, shareSettings] = await Promise.all([
    readPlanSubscriptionSummary(c.env, userId), listEnabledPlatforms(c.env.DB), readShareSettings(c.env),
  ])
  return c.json({
    source: 'plans',
    ...summary,
    supportedFormats: [...new Set(enabledFormats.flatMap(({ platform }) =>
      platform === 'auto' ? [] : [clientAliases[platform] ?? platform]))],
    importPlatforms: enabledFormats.filter(({ platform }) => platform !== 'auto'),
    shareEnabled: shareSettings.enabled && shareSettings.createAllowed,
    latestExpiresAt: summary.expiresAt,
  })
})

unifiedUserRoutes.get('/presentation', async c => {
  const { DB } = c.env
  const userId = c.get('principal').id
  const [ownsInstances, platforms, shares] = await Promise.all([
    ownsPlanInstances(DB, userId), listEnabledPlatforms(DB), readShareSettings(c.env),
  ])
  return c.json({
    ownsInstances,
    importPlatforms: platforms.filter(({ platform }) => platform !== 'auto')
      .map(({ platform, displayName }) => ({ platform, displayName })),
    shareEnabled: shares.enabled && shares.createAllowed,
  })
})

unifiedUserRoutes.get('/node-browser', async c => {
  const query = parseNodeBrowserQuery(c.req.query())
  const user = await readPlanUser(c.env.DB, c.get('principal').id)
  if (!planUserEnabled(user)) throw subscriptionNotFound()
  const entitlement = await resolveForApi(c.env.DB, user, null, Date.now(), true)
  return c.json(projectNodeBrowser(entitlement, query))
})

unifiedUserRoutes.get('/nodes', async c => {
  const user = await readPlanUser(c.env.DB, c.get('principal').id)
  if (!planUserEnabled(user)) throw subscriptionNotFound()
  const { nodes } = await resolveForApi(c.env.DB, user, null, Date.now())
  return c.json({ nodes: nodes.map(node => ({ name: node.displayName, protocol: node.protocol })) })
})

unifiedUserRoutes.post('/reset-token', async c => {
  const user = c.get('principal').id
  const access = await readUserAccess(c.env.DB, { userId: user })
  if (!accountAvailable(access) || (access.revision === null && !await ownsPlanInstances(c.env.DB, user))) {
    throw subscriptionNotFound()
  }
  await changeToken(c.env, user, null, user, 'reset', access.revision ?? undefined)
  return c.json({ ok: true })
})

export const unifiedAdminRoutes = new Hono<AppEnv>()
unifiedAdminRoutes.get('/subscriptions', async c => {
  const [subscriptions, plans] = await Promise.all([listAllSubscriptions(c.env), listPlans(c.env.DB)])
  const plansById = new Map(plans.map(plan => [plan.id, plan]))
  const now = Date.now()
  const view = (sub: (typeof subscriptions)[number]) => {
    const plan = sub.planId ? plansById.get(sub.planId) ?? null : null
    return {
      id: sub.id,
      userId: sub.userId,
      name: sub.name,
      groupIds: sub.groupIds,
      tokenPrefix: sub.tokenPrefix,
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
  const query = c.req.query()
  if (query.page === undefined && query.pageSize === undefined) {
    return c.json({ subscriptions: subscriptions.map(view) })
  }
  const requestedPage = Number.parseInt(query.page ?? '', 10)
  const requestedPageSize = Number.parseInt(query.pageSize ?? '', 10)
  const page = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1
  const pageSize = Number.isFinite(requestedPageSize) && requestedPageSize > 0 ? Math.min(requestedPageSize, 100) : 20
  return c.json({
    subscriptions: subscriptions.slice((page - 1) * pageSize, page * pageSize).map(view),
    total: subscriptions.length,
    page,
    pageSize,
  })
})

unifiedAdminRoutes.route('/plan-templates', entitlementTemplateRoutes)
const bindings = '/users/:id/template-bindings'
const subscription = '/users/:id/subscription'
unifiedAdminRoutes.use(bindings, privateResponse)
unifiedAdminRoutes.use(`${bindings}/*`, privateResponse)
unifiedAdminRoutes.use(`${subscription}/*`, privateResponse)

unifiedAdminRoutes.get(bindings, async c => {
  const db = c.env.DB
  const userId = c.req.param('id')
  if (!await readPlanUser(db, userId)) throw subscriptionNotFound()
  const [revision, rows] = await Promise.all([readBindingRevision(db, userId), readBindings(db, userId)])
  return c.json({ revision, bindings: rows.map(row => ({
    ...bindingView(row), templateStatus: row.template_status, templateRevision: row.template_revision,
    scope: row.owner_user_id === null ? 'shared' : 'private',
  })) })
})

unifiedAdminRoutes.post(`${bindings}/private-template`, async c => {
  const userId = c.req.param('id')
  if (!accountAvailable(await readUserAccess(c.env.DB, { userId }))) throw subscriptionNotFound()
  const input = await readJson(c, templateInputSchema)
  const template = await createEntitlementTemplate(c.env.DB, input, c.get('principal').id, 'enabled', userId)
  return c.json({ template: { ...template, scope: 'private', ownerUserId: userId } }, 201)
})

unifiedAdminRoutes.get(`${bindings}/:templateId/preview`, async c => {
  const revision = c.req.query('expectedRevision')
  const expiryType = c.req.query('expiry') ?? 'default'
  const time = c.req.query('time')
  const mode = c.req.query('mode') ?? 'assign'
  const startsAt = c.req.query('startsAt')
  const isReplace = mode === 'replace' || mode === 'replaceAll'
  const args = {
    mode, expectedRevision: revision === undefined ? undefined : Number(revision), requestId: 'preview',
    ...(startsAt !== undefined ? { startsAt: Number(startsAt) } : {}),
    ...(mode === 'assign' || mode === 'renew' || isReplace ? { expiry: expiryType === 'duration'
      ? { type: 'duration', duration: { unit: c.req.query('unit'), value: Number(time) } }
      : expiryType === 'absolute' ? { type: 'absolute', expiresAt: Number(time) } : { type: expiryType } } : {}),
    ...(isReplace ? { newTemplateId: c.req.param('templateId') } : {}),
    ...(mode === 'replace' ? { oldTemplateId: c.req.query('oldTemplateId') } : {}),
    ...(mode === 'replaceAll' ? { confirm: c.req.query('confirm') === 'true' } : {}),
  }
  const input = (isReplace ? replaceInput : bindingInput).safeParse(args)
  if (!input.success) throw apiError(400, 'BINDING_PREVIEW_INVALID', '授权预览参数无效')
  const { changes } = await planBinding(c.env.DB, c.req.param('id'), c.req.param('templateId'), input.data, Date.now())
  return c.json({ changes: changesView(changes) })
})

unifiedAdminRoutes.put(`${bindings}/:templateId`, async c => {
  const input = await readJson(c, bindingInput)
  const result = await mutateBinding(c.env, c.req.param('id'), c.req.param('templateId'), input, c.get('principal').id)
  return c.json({ revision: result.revision, changes: changesView(result.changes) })
})

unifiedAdminRoutes.delete(`${bindings}/:templateId`, async c => {
  const input = await readJson(c, removeInput)
  const result = await mutateBinding(c.env, c.req.param('id'), c.req.param('templateId'),
    { ...input, mode: 'revoke' }, c.get('principal').id)
  return c.json({ revision: result.revision, changes: changesView(result.changes) })
})

unifiedAdminRoutes.post(`${bindings}/replace`, async c => {
  const input = await readJson(c, replaceInput)
  const result = await mutateBinding(c.env, c.req.param('id'), input.newTemplateId, input, c.get('principal').id)
  return c.json({ revision: result.revision, changes: changesView(result.changes) })
})

unifiedAdminRoutes.post(`${subscription}/reset-token`, async c => {
  const input = await readJson(c, resetInput)
  const id = c.req.param('id')
  const actor = c.get('principal').id
  const access = await readUserAccess(c.env.DB, { userId: id })
  if (!accountAvailable(access) || access.revision === null) throw subscriptionNotFound()
  if (access.revision !== input.expectedRevision) throw bindingConflict()
  await changeToken(c.env, id, null, actor, 'reset', input.expectedRevision)
  return c.json({ revision: input.expectedRevision + 1 })
})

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

unifiedAdminRoutes.get(`${subscription}/summary`, async c => {
  const db = c.env.DB
  const userId = c.req.param('id')
  const { summary, entitlement, timeline } = await resolveAdminSubscription(db, userId, Date.now())
  const [tokens, logs] = await Promise.all([
    unifiedOperationsEnabled(db).then(enabled => enabled ? listActiveTokens(db, userId) : []),
    db.prepare(`SELECT id, action, created_at AS createdAt FROM audit_logs
      WHERE target_type='user' AND target_id=? ORDER BY created_at DESC, id DESC LIMIT 50`)
      .bind(userId).all<{ id: string; action: string; createdAt: string }>(),
  ])
  const aggregate = tokens.find(token => token.scope === 'aggregate')
  const token = aggregate ? await revealPlanToken(c.env, aggregate) : null
  const subscriptionUrl = token ? await new DomainService(db).buildUnifiedSubscriptionUrl(token) : null
  return c.json({
    expiresAt: iso(summary.validUntil), permanent: summary.hasPermanentActivePlan,
    status: summary.accessStatus, effectiveBindingCount: summary.active,
    latestExpiresAt: iso(timeline?.latestExpiry ?? null), lastExpiredAt: iso(summary.lastExpiredAt),
    nodes: entitlement.nodes.map(node => ({ name: node.displayName, protocol: node.protocol })),
    subscriptionUrl,
    tokenRevision: (await readUserAccess(db, { userId }))?.revision ?? null,
    logs: logs.results,
  })
})

unifiedAdminRoutes.get(`${subscription}/preview`, async c => {
  const client = clientIdSchema.safeParse(c.req.query('client') ?? 'generic')
  if (!client.success) throw apiError(400, 'SUBSCRIPTION_CLIENT_NOT_FOUND', '订阅格式不存在')
  const now = Date.now()
  const db = c.env.DB
  const userId = c.req.param('id')
  const { summary, entitlement: { catalog, nodes }, timeline } = await resolveAdminSubscription(db, userId, now)
  const nextTransition = Math.min(timeline?.nextStart ?? Infinity, summary.nextExpiryAt ?? Infinity)
  const output = await renderResolvedSubscription(c.env, { id: null, revision: 1 }, client.data,
    { catalog, nodes, speed: 0, zeroNodeReason: nodes.length ? null : 'noEnabledNodes' }, new Date(now).toISOString())
  return c.json({
    status: summary.accessStatus, expiresAt: iso(summary.validUntil), permanent: summary.hasPermanentActivePlan,
    nextTransitionAt: Number.isFinite(nextTransition) ? iso(nextTransition) : null,
    nodeCount: nodes.length, outputNodes: output.outputNodes, diagnostics: [],
    rendererDiagnostics: output.diagnostics,
  })
})

unifiedAdminRoutes.get(`${subscription}/fetch-stats`, async c => {
  const userId = c.req.param('id')
  if (!await readUserAccess(c.env.DB, { userId })) throw subscriptionNotFound()
  return c.json({ fetches: await readUserFetchSummary(c.env.DATA, userId, []), measuredTraffic: null })
})

export const unifiedPublicRoutes = new Hono<AppEnv>()
unifiedPublicRoutes.all('/s', c => {
  c.header('Cache-Control', 'private, no-store')
  throw subscriptionNotFound()
})
function publicRateLimited(c: Context<AppEnv>) {
  c.header('Retry-After', '60')
  return apiError(429, 'SUBSCRIPTION_RATE_LIMITED', '请求过于频繁')
}

// A browser document asks for text/html and has no client segment. Those
// navigations render the share page. Other clients keep the JSON contract.
function shareDocument(c: Context<AppEnv>): boolean {
  return !c.req.param('client') && (c.req.header('Accept') ?? '').includes('text/html')
}

async function shareShell(c: Context<AppEnv>): Promise<Response> {
  const shell = await c.env.ASSETS.fetch(new URL('/', c.req.url))
  const headers = new Headers(shell.headers)
  headers.set('Cache-Control', 'private, no-store')
  headers.set('Referrer-Policy', 'no-referrer')
  const html = await shell.text()
  // Vite's dev shell has one inline refresh preamble. The document CSP
  // allows that exact script so the share page can render during local dev.
  const preamble = html.match(/<script type="module">([\s\S]*?injectIntoGlobalHook[\s\S]*?)<\/script>/u)
  if (preamble) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(preamble[1])))
    let binary = ''
    for (const byte of digest) binary += String.fromCharCode(byte)
    const hash = btoa(binary)
    headers.set('Content-Security-Policy', "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; img-src 'self' data: https://www.gravatar.com https://api.dicebear.com; style-src 'self' 'unsafe-inline'; script-src 'self' 'sha256-" + hash + "'; connect-src 'self'")
  }
  headers.delete('content-length')
  return new Response(html, { status: shell.status, headers })
}

async function limitPublicFetch(c: Context<AppEnv>, next: () => Promise<void>) {
  c.header('Cache-Control', 'private, no-store')
  c.header('Referrer-Policy', 'no-referrer')
  const address = c.req.header('CF-Connecting-IP') ?? 'no-edge-address'
  if (!await allowSubscriptionFetch(c.env.DB, 'address', address, undefined, 'unified_subscription')) throw publicRateLimited(c)
  const configured = Number(c.env.PUBLIC_FETCH_GLOBAL_LIMIT)
  const globalLimit = Number.isSafeInteger(configured) && configured > 0 ? configured : 2400
  if (!await allowSubscriptionFetch(c.env.DB, 'global', 'all', globalLimit, 'unified_subscription')) throw publicRateLimited(c)
  await next()
}

unifiedPublicRoutes.use('/s/*', limitPublicFetch)
unifiedPublicRoutes.use('/sub/*', limitPublicFetch)

async function publicClient(c: Context<AppEnv>, defaultClient?: string | null) {
  const detected = clientFromUserAgent((c.req.header('User-Agent') ?? '').slice(0, 512))
  const pathClient = c.req.param('client')
  const requested = (pathClient ?? c.req.query('format') ??
    (detected === 'generic' ? defaultClient ?? detected : detected)).toLowerCase()
  // A path segment is a platform key: resolve it against the database first
  // so admin-added platforms render and admin-deleted ones 404. ?format=
  // and User-Agent detection keep the previous alias behaviour untouched.
  if (pathClient !== undefined) {
    const resolved = await resolveSubscriptionClient(c.env.DB, requested)
    if (resolved === null) throw apiError(404, 'SUBSCRIPTION_CLIENT_NOT_FOUND', '订阅格式不存在')
    return resolved
  }
  const client = clientIdSchema.safeParse(clientAliases[requested] ?? requested)
  if (!client.success) throw apiError(404, 'SUBSCRIPTION_CLIENT_NOT_FOUND', '订阅格式不存在')
  return client.data
}

function etagMatches(c: Context<AppEnv>, etag: string) {
  return c.req.header('If-None-Match')?.split(',')
    .some(value => value.trim().replace(/^W\//u, '') === etag)
}

async function renderPlanLink(c: Context<AppEnv>, userId: string, instanceId: string | null,
  event: Extract<ActivityEvent, { type: 'subscription.fetch' }>, member?: { memberId: string; digest: string }) {
  const db = c.env.DB
  const user = await readPlanUser(db, userId)
  if (!planUserEnabled(user)) throw subscriptionNotFound()
  const instance = instanceId === null ? null : await readOwnedInstance(db, instanceId, userId, true)
  if (instanceId !== null && !instance) throw subscriptionNotFound()
  if (instance) {
    event.details.planName = instance.name
    event.details.expiresAt = instance.expires_at
    if (instance.status === 'revoked') throw subscriptionNotFound()
  }
  const key = `user:${member?.memberId ?? userId}`
  if (!await allowSubscriptionFetch(db, 'subscription', key, undefined, 'unified_subscription')) {
    event.details.reason = 'rate_limited'
    throw publicRateLimited(c)
  }
  const now = Date.now()
  const expired = instance && instanceDisplayStatus(instance, now) === 'expired'
  const access = await readUserAccess(db, { userId })
  const client = await publicClient(c, access?.default_client)
  event.details.requestedFormat = client
  let status = 500
  try {
    const { catalog, nodes, effectivePlans } = await resolveForApi(db, user, instanceId, now, true)
    event.details.planCount = effectivePlans.length
    if (instanceId === null && effectivePlans.length) {
      event.details.planNames = [...new Set(effectivePlans.map(plan => plan.id))].sort().slice(0, 25)
      event.details.expiresAt = effectivePlans.reduce<number | null>((latest, plan) =>
        latest === null || plan.expires_at === null ? null : Math.max(latest, plan.expires_at), 0)
    }
    const artifact = await renderResolvedSubscription(c.env, { id: null, revision: access?.revision ?? 1 }, client,
      { catalog, nodes, speed: 0, zeroNodeReason: nodes.length ? null : 'noEnabledNodes' }, new Date(now).toISOString())
    enforceUnifiedOutputLimit(artifact.body)
    if (member && !await readMemberScope(db, member.digest)) throw subscriptionNotFound()
    c.header('Cache-Control', 'private, no-store')
    c.header('Referrer-Policy', 'no-referrer')
    c.header('Content-Type', artifact.contentType)
    c.header('Content-Disposition', `attachment; filename="${artifact.fileName.replaceAll('"', '')}"`)
    c.header('x-subscription-client', client)
    event.outputFormat = artifact.client
    event.details.nodeCount = artifact.outputNodes
    event.details.artifactSource = artifact.templateVersionId ? 'custom_template' : 'builtin'
    if (artifact.available) {
      c.header('ETag', artifact.etag)
      if (etagMatches(c, artifact.etag)) {
        status = 304
        event.outcome = 'not_modified'
        event.details.bodyTransferred = false
        return c.body(null, 304)
      }
    }
    status = 200
    event.outcome = artifact.available ? 'returned' : 'empty'
    event.details.bodyTransferred = true
    if (!artifact.available) event.details.reason = expired ? 'expired' : effectivePlans.length ? 'no_nodes' : 'no_effective_plan'
    return c.body(artifact.body)
  } catch (error) {
    if (error instanceof ApiError) status = error.status
    throw error
  } finally {
    stageSubscriptionFetch(key, {
      at: new Date().toISOString(), platform: client, ok: status < 400, status, durationMs: Date.now() - now,
    })
    c.executionCtx.waitUntil(noteSubscriptionFetch(c.env.DATA, key))
  }
}

unifiedPublicRoutes.get('/sub/:token/:client?', async c => {
  const raw = c.req.param('token')
  if (!tokenPattern.test(raw) || !await planStorageAvailable(c.env.DB)) return c.notFound()
  const digest = await hashToken(raw)
  const tokenAllowed = await allowSubscriptionFetch(c.env.DB, 'subscription', `token:${digest}`, undefined, 'unified_subscription')
  const member = await readMemberScope(c.env.DB, digest)
  const alias = member ? null : await readAliasTarget(c.env.DB, digest)
  const target = member ? { userId: member.ownerId, instanceId: member.instanceId } : alias
  try {
    if (!target) {
      const attributed = c.req.method === 'GET' ? await readMemberAttribution(c.env.DB, digest) : null
      if (!attributed) {
        if (!tokenAllowed) throw publicRateLimited(c)
        return c.notFound()
      }
      return await trackSubscription(c, attributed.ownerId, attributed.instanceId, attributed.memberId, async event => {
        if (!tokenAllowed) throw publicRateLimited(c)
        const instance = await readOwnedInstance(c.env.DB, attributed.instanceId, attributed.ownerId, true)
        if (instance) {
          event.details.planName = instance.name
          event.details.expiresAt = instance.expires_at
          if (instanceDisplayStatus(instance, Date.now()) === 'expired') event.details.reason = 'expired'
        }
        throw subscriptionNotFound()
      })
    }
    return await trackSubscription(c, target.userId, target.instanceId, member?.memberId, async event => {
      if (!tokenAllowed) throw publicRateLimited(c)
      await requireUnifiedSubscription(c.env.DB, true)
      return renderPlanLink(c, target.userId, target.instanceId, event, member ? { memberId: member.memberId, digest } : undefined)
    })
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return c.notFound()
    throw error
  }
})

unifiedPublicRoutes.get('/s/:token/:client?', async c => {
  const raw = c.req.param('token')
  const document = shareDocument(c)
  // Legacy browser navigations still reach the share UI for short or malformed
  // links. Phase 3 credentials have a fixed 43-character shape.
  const legacyDocument = document && raw.length !== 43
  if (!tokenPattern.test(raw)) {
    if (legacyDocument) return shareShell(c)
    throw subscriptionNotFound()
  }
  const tokenHash = await hashToken(raw)
  const tokenAllowed = await allowSubscriptionFetch(c.env.DB, 'subscription', `token:${tokenHash}`, undefined, 'unified_subscription')
  const planStorage = await planStorageAvailable(c.env.DB)
  const planToken = planStorage ? await readPlanToken(c.env.DB, tokenHash) : null
  if (planToken) {
    const instanceId = planToken.scope === 'package' ? planToken.user_plan_id : null
    return trackSubscription(c, planToken.user_id, instanceId, undefined, async event => {
      if (!tokenAllowed) throw publicRateLimited(c)
      if (planToken.revoked_at !== null) {
        event.details.reason = 'revoked'
        throw subscriptionNotFound()
      }
      await requireUnifiedSubscription(c.env.DB, true)
      if (planToken.scope === 'package' && instanceId === null) throw subscriptionNotFound()
      return renderPlanLink(c, planToken.user_id, instanceId, event)
    })
  }
  if (!tokenAllowed) throw publicRateLimited(c)
  if (document && await readShare(c.env, tokenHash)) return shareShell(c)
  if (legacyDocument || document && !planStorage) return shareShell(c)
  throw subscriptionNotFound()
})

unifiedPublicRoutes.all('/s/*', () => { throw subscriptionNotFound() })
