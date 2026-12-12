import { parseNodeBrowserQuery, projectNodeBrowser } from '../plans/node-browser.js'
import { trackSubscription } from '../activity/subscription.js'
import type { ActivityEvent } from '../activity/events.js'
import { readMemberAttribution, readMemberScope } from '../plans/memberships.js'
import { executeWebAction } from '../admin/actions/web.js'
import { instanceDisplayStatus, planUserEnabled, readPlanUser } from '../plans/entitlements.js'
import { resolveForApi } from '../plans/routes.js'
import {
  createPrivateTemplateBinding, deleteUserTemplateBinding, listSubscriptions, listUserTemplateBindings,
  previewUserSubscription, previewUserTemplateBinding, readUserSubscriptionFetchStats, readUserSubscriptionSummary,
  replaceUserTemplateBindings, resetUserSubscriptionToken, updateUserTemplateBinding,
} from '../plans/admin-actions.js'
import { changeToken, readOwnedInstance } from '../plans/service.js'
import { planStorageAvailable, readAliasTarget, readPlanToken } from '../plans/tokens.js'
import { ownsPlanInstances, readPlanSubscriptionSummary } from '../plans/subscription-summary.js'
import { tokenPattern } from './subscription-token.js'
import { readShare, readShareSettings } from '../shares/repository.js'
import { noteSubscriptionFetch, stageSubscriptionFetch } from './fetch-stats.js'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { requireAuth } from '../accounts/auth.js'
import { listEnabledPlatforms, resolveSubscriptionClient } from '../domains/service.js'
import { apiError, ApiError } from '../platform/api-error.js'
import { hashToken } from '../platform/crypto.js'
import { readJson, shellContentSecurityPolicy } from '../platform/http.js'
import { clientAliases, clientFromUserAgent } from './public-client.js'
import { bindingInput, replaceInput } from './bindings.js'
import { renderResolvedSubscription } from './compiler.js'
import { entitlementTemplateRoutes } from './entitlement-template-routes.js'
import { templateInputSchema } from './entitlement-templates.js'
import { allowSubscriptionFetch, allowSubscriptionFetchBatch, chargeGlobalSubscriptionFetch, chargeInvalidSubscriptionCredential, subscriptionFetchAllowed, subscriptionFetchStatement } from './public-rate-limit.js'
import { clientIdSchema } from './schema.js'
import { enforceUnifiedOutputLimit } from './unified-artifacts.js'
import { accountAvailable, readUserAccess, readUserAccessStatement, requireUnifiedSubscription, subscriptionNotFound, type UserAccess } from './user-access.js'
import { subscriptionDownloadName } from './subscription-naming.js'
import { requireUserPageEnabled } from '../system/user-settings.js'

const resetInput = z.strictObject({ expectedRevision: z.number().int().positive() })
const removeInput = resetInput.extend({ requestId: z.string().min(1).max(128) })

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
  await requireUserPageEnabled(c.env.DB, 'user_settings.subscriptions.page_enabled')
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
  await requireUserPageEnabled(c.env.DB, 'user_settings.subscriptions.page_enabled')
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
  await requireUserPageEnabled(c.env.DB, 'user_settings.nodes.page_enabled')
  const query = parseNodeBrowserQuery(c.req.query())
  const user = await readPlanUser(c.env.DB, c.get('principal').id)
  if (!planUserEnabled(user)) throw subscriptionNotFound()
  const entitlement = await resolveForApi(c.env.DB, user, null, Date.now(), true)
  return c.json(projectNodeBrowser(entitlement, query, user.username))
})

unifiedUserRoutes.get('/nodes', async c => {
  await requireUserPageEnabled(c.env.DB, 'user_settings.nodes.page_enabled')
  const user = await readPlanUser(c.env.DB, c.get('principal').id)
  if (!planUserEnabled(user)) throw subscriptionNotFound()
  const { nodes } = await resolveForApi(c.env.DB, user, null, Date.now())
  return c.json({ nodes: nodes.map(node => ({ name: node.displayName, protocol: node.protocol })) })
})

unifiedUserRoutes.post('/reset-token', async c => {
  await requireUserPageEnabled(c.env.DB, 'user_settings.subscriptions.page_enabled')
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
  const query = c.req.query()
  return c.json(await executeWebAction(c, listSubscriptions, {
    ...(query.page === undefined ? {} : { page: query.page }),
    ...(query.pageSize === undefined ? {} : { pageSize: query.pageSize }),
  }))
})

unifiedAdminRoutes.route('/plan-templates', entitlementTemplateRoutes)
const bindings = '/users/:id/template-bindings'
const subscription = '/users/:id/subscription'
unifiedAdminRoutes.use(bindings, privateResponse)
unifiedAdminRoutes.use(`${bindings}/*`, privateResponse)
unifiedAdminRoutes.use(`${subscription}/*`, privateResponse)

unifiedAdminRoutes.get(bindings, async c =>
  c.json(await executeWebAction(c, listUserTemplateBindings, { userId: c.req.param('id') })))

unifiedAdminRoutes.post(`${bindings}/private-template`, async c => {
  const userId = c.req.param('id')
  if (!accountAvailable(await readUserAccess(c.env.DB, { userId }))) throw subscriptionNotFound()
  const input = await readJson(c, templateInputSchema)
  return c.json(await executeWebAction(c, createPrivateTemplateBinding, { ...input, userId, key: crypto.randomUUID() }), 201)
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
  return c.json(await executeWebAction(c, previewUserTemplateBinding, {
    userId: c.req.param('id'), templateId: c.req.param('templateId'), operation: input.data,
  }))
})

unifiedAdminRoutes.put(`${bindings}/:templateId`, async c => {
  const input = await readJson(c, bindingInput)
  return c.json(await executeWebAction(c, updateUserTemplateBinding, {
    userId: c.req.param('id'), templateId: c.req.param('templateId'), operation: input,
  }))
})

unifiedAdminRoutes.delete(`${bindings}/:templateId`, async c => {
  const input = await readJson(c, removeInput)
  return c.json(await executeWebAction(c, deleteUserTemplateBinding, {
    userId: c.req.param('id'), templateId: c.req.param('templateId'), operation: { ...input, mode: 'revoke' },
  }))
})

unifiedAdminRoutes.post(`${bindings}/replace`, async c => {
  const input = await readJson(c, replaceInput)
  return c.json(await executeWebAction(c, replaceUserTemplateBindings, { userId: c.req.param('id'), operation: input }))
})

unifiedAdminRoutes.post(`${subscription}/reset-token`, async c => {
  const input = await readJson(c, resetInput)
  return c.json(await executeWebAction(c, resetUserSubscriptionToken, { userId: c.req.param('id'), ...input }))
})

unifiedAdminRoutes.get(`${subscription}/summary`, async c =>
  c.json(await executeWebAction(c, readUserSubscriptionSummary, { userId: c.req.param('id') })))

unifiedAdminRoutes.get(`${subscription}/preview`, async c =>
  c.json(await executeWebAction(c, previewUserSubscription, {
    userId: c.req.param('id'), client: c.req.query('client') ?? 'generic',
  })))

unifiedAdminRoutes.get(`${subscription}/fetch-stats`, async c =>
  c.json(await executeWebAction(c, readUserSubscriptionFetchStats, { userId: c.req.param('id') })))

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
  // Vite's dev shell has one inline refresh preamble; the shared helper (F14)
  // allows that exact script by hash so the share page renders during local
  // dev, and keeps the strict policy for the production build.
  headers.set('Content-Security-Policy', await shellContentSecurityPolicy(html))
  headers.delete('content-length')
  return new Response(html, { status: shell.status, headers })
}

function publicFetchGlobalLimit(env: Env): number {
  const configured = Number(env.PUBLIC_FETCH_GLOBAL_LIMIT)
  return Number.isSafeInteger(configured) && configured > 0 ? configured : 2400
}

async function limitPublicFetch(c: Context<AppEnv>, next: () => Promise<void>) {
  c.header('Cache-Control', 'private, no-store')
  c.header('Referrer-Policy', 'no-referrer')
  const address = c.req.header('CF-Connecting-IP') ?? 'no-edge-address'
  // N02: source admission happens here, before any shared-window charge. The
  // global bucket is only written after the credential passes basic checks
  // in the route handler, so a source past its own limit (or flooding invalid
  // credentials) no longer drains the quota shared with valid clients.
  const [addressAllowed] = await allowSubscriptionFetchBatch(c.env.DB, [
    { scope: 'address', subject: address },
  ], 'unified_subscription')
  if (!addressAllowed) throw publicRateLimited(c)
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
  const [user, instance] = await Promise.all([
    readPlanUser(db, userId),
    instanceId === null ? Promise.resolve(null) : readOwnedInstance(db, instanceId, userId, true),
  ])
  if (!planUserEnabled(user)) throw subscriptionNotFound()
  if (instanceId !== null && !instance) throw subscriptionNotFound()
  if (instance) {
    event.details.planName = instance.name
    event.details.expiresAt = instance.expires_at
    if (instance.status === 'revoked') throw subscriptionNotFound()
  }
  // 下发文件名按订阅名称规则生成：聚合订阅 = 品牌名.用户名，单个订阅 = 套餐名称.用户名。
  const downloadName = await subscriptionDownloadName(db, user.username, instance?.name ?? null)
  const key = `user:${member?.memberId ?? userId}`
  // Batch the rate-limit write with the access read: one D1 round trip instead
  // of a write round trip plus a read round trip on every subscription fetch.
  const subscriptionCheck = { scope: 'subscription' as const, subject: key }
  const [limitResult, accessResult] = await db.batch([
    await subscriptionFetchStatement(db, subscriptionCheck, 'unified_subscription'),
    readUserAccessStatement(db, { userId }),
  ])
  if (!subscriptionFetchAllowed(limitResult, subscriptionCheck)) {
    event.details.reason = 'rate_limited'
    throw publicRateLimited(c)
  }
  const now = Date.now()
  const expired = instance && instanceDisplayStatus(instance, now) === 'expired'
  const access = (accessResult.results[0] ?? null) as UserAccess | null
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
    c.header('Content-Disposition', `attachment; filename="${downloadName}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`)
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
        await chargeInvalidSubscriptionCredential(c.env.DB, publicFetchGlobalLimit(c.env))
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
        await chargeInvalidSubscriptionCredential(c.env.DB, publicFetchGlobalLimit(c.env))
        throw subscriptionNotFound()
      })
    }
    return await trackSubscription(c, target.userId, target.instanceId, member?.memberId, async event => {
      if (!tokenAllowed) throw publicRateLimited(c)
      await requireUnifiedSubscription(c.env.DB, true)
      // N02: charge the shared global window only now that the credential is
      // known valid and a download will actually be attempted.
      if (!await chargeGlobalSubscriptionFetch(c.env.DB, publicFetchGlobalLimit(c.env))) throw publicRateLimited(c)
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
  // One round trip for the token rate-limit write plus the token lookup reads;
  // D1 serializes writes, so separate calls queued this hot path behind them.
  const tokenCheck = { scope: 'subscription' as const, subject: `token:${tokenHash}` }
  const [tokenResult, storageResult, planTokenResult] = await c.env.DB.batch([
    await subscriptionFetchStatement(c.env.DB, tokenCheck, 'unified_subscription'),
    c.env.DB.prepare("SELECT 1 AS present FROM sqlite_schema WHERE type='table' AND name='subscription_tokens'"),
    c.env.DB.prepare('SELECT * FROM subscription_tokens WHERE token_digest=?').bind(tokenHash),
  ])
  const tokenAllowed = subscriptionFetchAllowed(tokenResult, tokenCheck)
  const planStorage = (storageResult.results[0] as { present: number } | undefined)?.present
  const planToken = planStorage ? (planTokenResult.results[0] ?? null) as Awaited<ReturnType<typeof readPlanToken>> : null
  if (planToken) {
    const instanceId = planToken.scope === 'package' ? planToken.user_plan_id : null
    return trackSubscription(c, planToken.user_id, instanceId, undefined, async event => {
      if (!tokenAllowed) throw publicRateLimited(c)
      if (planToken.revoked_at !== null) {
        event.details.reason = 'revoked'
        await chargeInvalidSubscriptionCredential(c.env.DB, publicFetchGlobalLimit(c.env))
        throw subscriptionNotFound()
      }
      await requireUnifiedSubscription(c.env.DB, true)
      if (planToken.scope === 'package' && instanceId === null) {
        await chargeInvalidSubscriptionCredential(c.env.DB, publicFetchGlobalLimit(c.env))
        throw subscriptionNotFound()
      }
      // N02: charge the shared global window only now that the credential is
      // known valid and a download will actually be attempted.
      if (!await chargeGlobalSubscriptionFetch(c.env.DB, publicFetchGlobalLimit(c.env))) throw publicRateLimited(c)
      return renderPlanLink(c, planToken.user_id, instanceId, event)
    })
  }
  if (!tokenAllowed) throw publicRateLimited(c)
  if (document && await readShare(c.env, tokenHash)) return shareShell(c)
  if (legacyDocument || document && !planStorage) return shareShell(c)
  // N02: invalid credentials are billed to their own window, never to the
  // global download quota shared with valid clients.
  await chargeInvalidSubscriptionCredential(c.env.DB, publicFetchGlobalLimit(c.env))
  throw subscriptionNotFound()
})

unifiedPublicRoutes.all('/s/*', () => { throw subscriptionNotFound() })
