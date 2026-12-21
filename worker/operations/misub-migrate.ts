import type { Handler, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { remoteFetchOrigins } from '../catalog/egress-policy.js'
import { resolveGroupNodes } from '../catalog/groups.js'
import { catalogSyncErrorCode, createSource, refreshSource, updateSource } from '../catalog/import-service.js'
import { classifyCatalogName, type CatalogRegion } from '../catalog/regions.js'
import { validateRemoteUrl } from '../catalog/remote.js'
import { readCatalog, writeCatalog } from '../catalog/repository.js'
import { groupIdSchema, sourceIdSchema, type CatalogSnapshot, type GroupId, type Source, type SourceId } from '../catalog/schema.js'
import { CATALOG_D1_READY_KEY, isModuleReady } from '../db/module-switch.js'
import { EntitlementResolver, planUserEnabled, type PlanUser } from '../plans/entitlements.js'
import { planDefinitions } from '../plans/repository.js'
import { updateDefinition } from '../plans/service.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { decryptText, readCryptoMaterial } from '../platform/crypto.js'
import { readJson } from '../platform/http.js'

export const MISUB_OPS_PATH = '/api/ops/misub-migrate-20261221'
const planName = 'AI订阅'
const qianlinkId = 'src_22'
const providers = {
  NovoNET: { origin: 'https://ls.novonet.cc', keep: ['jp', 'sg', 'us'] },
  'Mitce.io': { origin: 'https://mitce.io', keep: ['jp', 'sg', 'us', 'tw'] },
  muomi: { origin: 'https://45.202.241.61', keep: ['jp', 'sg', 'us'] },
} as const
const requiredGroups: GroupId[] = ['grp_9', 'grp_2', 'grp_3', 'grp_4']
const regionGroups: [GroupId, CatalogRegion[]][] = [
  ['grp_9', ['sg']], ['grp_2', ['jp']], ['grp_3', ['us']], ['grp_4', ['tw', 'apac', 'other']],
  ['grp_8', ['hk']], ['grp_5', ['eu']], ['grp_1', ['other']],
]

const urlField = z.string().trim().min(1).max(8192)
const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status') }),
  z.object({ action: z.literal('compare-url'), sourceId: sourceIdSchema, url: urlField }),
  z.object({ action: z.literal('add-source'), name: z.enum(['NovoNET', 'Mitce.io', 'muomi']), url: urlField,
    refreshIntervalMinutes: z.literal(60).default(60) }),
  z.object({ action: z.literal('enable-and-sync'), sourceId: sourceIdSchema }),
  z.object({ action: z.literal('sync'), sourceId: sourceIdSchema }),
  z.object({ action: z.literal('apply-classification') }),
  z.object({ action: z.literal('set-plan-groups'), planId: z.string().min(1).max(128), groupIds: z.array(groupIdSchema).max(6) }),
])

async function authenticated(expected?: string, supplied?: string) {
  if (!expected || !supplied || expected.length < 32 || supplied.length < 32) return false
  const encoder = new TextEncoder()
  const [left, right] = await Promise.all([expected, supplied].map(secret =>
    crypto.subtle.digest('SHA-256', encoder.encode(secret))))
  return crypto.subtle.timingSafeEqual(left, right)
}

function findSource(snapshot: CatalogSnapshot, id: SourceId) {
  const source = snapshot.sources.find(item => item.id === id)
  if (!source) throw apiError(404, 'CATALOG_SOURCE_NOT_FOUND', '来源不存在')
  return source
}

function sourceStatus(snapshot: CatalogSnapshot, source: Source) {
  return {
    id: source.id,
    enabled: source.enabled,
    nodeCount: snapshot.nodes.filter(node => node.sourceIds.includes(source.id)).length,
    lastSuccess: source.lastSuccessAt ?? null,
    lastError: source.lastErrorCode ?? null,
    httpStatus: source.sync?.httpStatus ?? null,
  }
}

function nameWithoutUrl(name: string) {
  return name.replace(/\b[a-z][a-z\d+.-]*:\/\/\S+/giu, '[redacted]')
}

function groupCounts(snapshot: CatalogSnapshot) {
  return snapshot.groups.map(group => ({ id: group.id, name: nameWithoutUrl(group.name),
    nodeCount: resolveGroupNodes(snapshot, group.id).length }))
}

async function sourceUrls(env: Env, snapshot: CatalogSnapshot) {
  const remote = snapshot.sources.filter(source => source.encryptedUrl)
  if (!remote.length) return new Map<SourceId, string>()
  const material = await readCryptoMaterial(env.DATA)
  return new Map(await Promise.all(remote.map(async source =>
    [source.id, await decryptText(source.encryptedUrl!, material.encryptionKey)] as const)))
}

function recommendedGroups(snapshot: CatalogSnapshot) {
  const optional = new Set<GroupId>()
  const qianlink = snapshot.sources.find(source => source.id === qianlinkId && source.enabled)
  if (qianlink) {
    for (const node of snapshot.nodes) {
      if (!node.enabled || !node.sourceIds.includes(qianlinkId)) continue
      const region = classifyCatalogName(node.displayName)
      if (region === 'hk') optional.add('grp_8')
      if (region === 'eu') optional.add('grp_5')
    }
  }
  return [...requiredGroups, ...optional]
}

function sameGroups(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every(id => right.includes(id))
}

async function planGroups(db: D1Database, planId: string) {
  return (await db.prepare('SELECT group_id FROM plan_node_groups WHERE plan_id=? ORDER BY group_id').bind(planId)
    .all<{ group_id: GroupId }>()).results.map(row => row.group_id)
}

async function readWuyang(db: D1Database) {
  return db.prepare('SELECT id, username, enabled, deleted_at FROM users WHERE username=?').bind('wuyang').first<PlanUser>()
}

async function applyClassification(env: Env, snapshot: CatalogSnapshot) {
  const urls = await sourceUrls(env, snapshot)
  const managed = new Map<SourceId, readonly CatalogRegion[]>()
  for (const { origin, keep } of Object.values(providers)) {
    const matches = [...urls].filter(([, url]) => new URL(url).origin === origin)
    if (matches.length > 1) throw apiError(409, 'AMBIGUOUS_PROVIDER_SOURCE', '同一服务商存在多个来源')
    if (matches.length) managed.set(matches[0][0], keep)
  }
  const qianlink = findSource(snapshot, qianlinkId)
  if (new URL(urls.get(qianlink.id) ?? 'about:blank').origin !== 'https://sub.qianlink.link') {
    throw apiError(409, 'QIANLINK_SOURCE_MISMATCH', '来源与预期不符')
  }
  managed.set(qianlink.id, ['jp', 'sg', 'us', 'tw', 'hk', 'eu', 'apac', 'other'])

  const next = structuredClone(snapshot)
  let changed = false
  for (const [groupId, regions] of regionGroups) {
    const group = next.groups.find(item => item.id === groupId)
    if (!group) throw apiError(409, 'GROUP_NOT_FOUND', '缺少迁移分组')
    const sourceRegions = [...managed].flatMap(([sourceId, keep]) => {
      // Unknown qianlink nodes need to remain visible through the APAC group.
      const selected = groupId === 'grp_1'
        ? sourceId === qianlinkId ? [] : ['other' as const]
        : regions.filter(region => keep.includes(region))
      return selected.length ? [{ sourceId, regions: selected }] : []
    })
    const sourceIds = group.sourceIds.filter(id => !managed.has(id))
    if (sourceIds.length === group.sourceIds.length
      && JSON.stringify(group.rules?.sourceRegions ?? []) === JSON.stringify(sourceRegions)) continue
    group.sourceIds = sourceIds
    group.rules = { ...group.rules, sourceRegions }
    group.updatedAt = new Date().toISOString()
    changed = true
  }

  const user = await readWuyang(env.DB)
  if (planUserEnabled(user)) {
    const resolver = new EntitlementResolver(env.DB)
    const now = Date.now()
    const before = await resolver.resolve(user, null, now, undefined, false, snapshot)
    const after = await resolver.resolve(user, null, now, undefined, false, next)
    const ids = new Set(after.nodes.map(node => node.id))
    if (before.nodes.some(node => !ids.has(node.id) && node.sourceIds.includes(qianlinkId)
      && classifyCatalogName(node.displayName) !== undefined)) {
      throw apiError(409, 'QIANLINK_COVERAGE_LOSS', '先挂载建议分组并核对套餐快照')
    }
  }
  return groupCounts(changed ? await writeCatalog(env, next) : snapshot)
}

async function findExisting(env: Env, snapshot: CatalogSnapshot, name: string, url: string) {
  const byName = snapshot.sources.find(source => source.name.toLowerCase() === name.toLowerCase())
  if (byName) return byName
  const urls = await sourceUrls(env, snapshot)
  return snapshot.sources.find(source => urls.get(source.id) === url)
}

async function syncSource(env: Env, sourceId: SourceId, enable: boolean) {
  if (env.REQUIRE_WORKER_SECRETS !== 'true' && env.EGRESS_POLICY_ENFORCE !== 'true') {
    throw apiError(503, 'EGRESS_POLICY_REQUIRED', '需要启用抓取白名单')
  }
  const snapshot = await readCatalog(env)
  const source = findSource(snapshot, sourceId)
  const url = (await sourceUrls(env, { ...snapshot, sources: [source] })).get(sourceId)
  const origin = url && validateRemoteUrl(url).origin
  const inScope = Object.values(providers).some(provider => provider.origin === origin)
    || (sourceId === qianlinkId && origin === 'https://sub.qianlink.link')
  if (!inScope || !origin || !remoteFetchOrigins().has(origin) || (source.egress && source.egress.mode !== 'direct')) {
    throw apiError(409, 'MIGRATION_SOURCE_NOT_DIRECT', '来源须匹配本次迁移且使用直连')
  }
  if (enable && !source.enabled) await updateSource(env, sourceId, { enabled: true })
  const result = await refreshSource(env, sourceId, { requireEnabled: true, requireDirect: true })
  const current = await readCatalog(env)
  return { sourceId, syncStatus: result.success ? 'success' : 'failed',
    ...sourceStatus(current, findSource(current, sourceId)),
    errorCode: result.errorCode ?? (result.success ? null : result.source.lastErrorCode ?? 'REMOTE_CANCELLED') }
}

function existingStatus(snapshot: CatalogSnapshot, source: Source) {
  return { sourceId: source.id, reused: true, ...sourceStatus(snapshot, source),
    syncStatus: source.lastErrorCode ? 'failed' : source.lastSuccessAt ? 'success' : 'not-synced',
    errorCode: source.lastErrorCode ?? null }
}

export const authorizeMisubMigration: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!await authenticated(c.env.MISUB_MIGRATE_OPS_SECRET, c.req.header('x-ops-secret'))) {
    return c.json({ error: { code: 'NOT_FOUND' } }, 404)
  }
  await next()
}

export const misubMigration: Handler<AppEnv> = async c => {
  const env = c.env
  try {
    const request = await readJson(c, requestSchema, 400, { includeValidationDetails: false })
    if (!await isModuleReady(env.DB, CATALOG_D1_READY_KEY)) throw apiError(503, 'CATALOG_D1_REQUIRED', '需要 D1 目录')
    const snapshot = await readCatalog(env)
    switch (request.action) {
      case 'status': {
        const [plans, user] = await Promise.all([
          env.DB.prepare('SELECT id FROM plan_definitions WHERE name=? ORDER BY id').bind(planName).all<{ id: string }>(),
          readWuyang(env.DB),
        ])
        return c.json({
          sources: snapshot.sources.map(source => ({ name: nameWithoutUrl(source.name), ...sourceStatus(snapshot, source) })),
          groups: groupCounts(snapshot),
          plans: await Promise.all(plans.results.map(async ({ id }) =>
            ({ id, name: planName, groupIds: await planGroups(env.DB, id) }))),
          recommendedGroupIds: recommendedGroups(snapshot),
          wuyangNodeCount: planUserEnabled(user) ? await new EntitlementResolver(env.DB).countNodes(user, Date.now()) : 0,
        })
      }
      case 'compare-url': {
        const source = findSource(snapshot, request.sourceId)
        const urls = await sourceUrls(env, { ...snapshot, sources: [source] })
        return c.json({ same: urls.get(source.id) === validateRemoteUrl(request.url).href })
      }
      case 'add-source': {
        const url = validateRemoteUrl(request.url)
        if (url.origin !== providers[request.name].origin || !remoteFetchOrigins().has(url.origin)) {
          throw apiError(400, 'MIGRATION_ORIGIN_INVALID', '来源地址不在迁移白名单内')
        }
        const reuse = (state: CatalogSnapshot) => findExisting(env, state, request.name, url.href)
        const existing = await reuse(snapshot)
        if (existing) return c.json(existingStatus(snapshot, existing))
        try {
          const result = await createSource(env, { type: 'remote', name: request.name, url: url.href,
            refreshIntervalMinutes: request.refreshIntervalMinutes, deferSync: true, keepOnFailure: true }, { reuseSource: reuse })
          if (result.reused) {
            const current = await readCatalog(env)
            return c.json(existingStatus(current, findSource(current, result.source.id)))
          }
          return c.json({ reused: false, ...await syncSource(env, result.source.id, false) })
        } catch (error) {
          if (!(error instanceof ApiError) || error.code !== 'CATALOG_WRITE_CONFLICT') throw error
          const current = await readCatalog(env)
          const winner = await reuse(current)
          if (!winner) throw error
          return c.json(existingStatus(current, winner))
        }
      }
      case 'enable-and-sync':
      case 'sync':
        return c.json(await syncSource(env, request.sourceId, request.action === 'enable-and-sync'))
      case 'apply-classification':
        return c.json({ groups: await applyClassification(env, snapshot) })
      case 'set-plan-groups': {
        const plan = await planDefinitions.get(env.DB, request.planId)
        if (!plan || plan.name !== planName || plan.archived_at !== null) {
          throw apiError(404, 'MIGRATION_PLAN_NOT_FOUND', '迁移套餐不存在')
        }
        const groupIds = [...new Set(request.groupIds)]
        const recommendedGroupIds = recommendedGroups(snapshot)
        if (!sameGroups(groupIds, recommendedGroupIds)) {
          return c.json({ error: { code: 'MIGRATION_PLAN_GROUPS_INVALID' }, recommendedGroupIds }, 409)
        }
        const current = await planGroups(env.DB, plan.id)
        if (!sameGroups(current, groupIds)) {
          await updateDefinition(env.DB, plan.id, plan.version, { nodeGroupIds: groupIds }, 'ops:misub-migrate', false,
            { auditDetail: { source: 'misub-migrate' } })
        }
        return c.json({ planId: plan.id, groupIds })
      }
    }
  } catch (error) {
    if (error instanceof ApiError) return c.json({ error: { code: error.code } }, error.status)
    const code = catalogSyncErrorCode(error)
    return c.json({ error: { code } }, code === 'IMPORT_FAILED' ? 500 : 409)
  }
}
