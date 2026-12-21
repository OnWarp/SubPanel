import type { Handler, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { deleteCatalogSource, updateCatalogSourceEgress } from '../catalog/admin-service.js'
import { resolveGroupNodes } from '../catalog/groups.js'
import {
  catalogSyncErrorCode,
  refreshSource,
  type SourceOperationResult,
} from '../catalog/import-service.js'
import { isProxyEgressNode, PROXY_EGRESS_PROTOCOLS } from '../catalog/proxy-egress.js'
import { classifyCatalogName } from '../catalog/regions.js'
import { readCatalog, writeCatalog } from '../catalog/repository.js'
import {
  nodeIdSchema,
  type CatalogSnapshot,
  type Node,
  type Source,
  type SourceEgress,
  type SourceId,
} from '../catalog/schema.js'
import { CATALOG_D1_READY_KEY, isModuleReady } from '../db/module-switch.js'
import { EntitlementResolver, planUserEnabled, type PlanUser } from '../plans/entitlements.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'

// One-time operations endpoint for the MiSub egress migration. It targets two
// hard-coded catalogue sources only, never accepts a caller-supplied source id,
// and reuses the existing catalogue services so validation and reconciliation
// stay in one place. Remove this file and its two app.ts lines once the
// coordinator has run it; see REPORT-ENGINE.md for the teardown steps.
export const MISUB_EGRESS_OPS_PATH = '/api/ops/misub-egress-20261221'
const mitceId: SourceId = 'src_23'
const mitceName = 'Mitce.io'
const muomiId: SourceId = 'src_24'
const muomiName = 'muomi'
const wuyangUsername = 'wuyang'

type OpsEnv = AppEnv['Bindings']

const requestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.literal('delete-mitce') }),
  z.strictObject({ action: z.literal('set-muomi-egress'), nodeId: nodeIdSchema }),
  z.strictObject({ action: z.literal('sync-muomi') }),
])

async function authenticated(expected?: string, supplied?: string) {
  if (!expected || !supplied || expected.length < 32 || supplied.length < 32) return false
  const encoder = new TextEncoder()
  const [left, right] = await Promise.all([expected, supplied].map(secret =>
    crypto.subtle.digest('SHA-256', encoder.encode(secret))))
  return crypto.subtle.timingSafeEqual(left, right)
}

// Neither the source name nor a node name may leak a URL or a host.
function nameWithoutUrl(name: string) {
  return name.replace(/[a-z][a-z\d+.-]*:\/\/\S+/giu, '[redacted]')
}

function egressView(source: Source) {
  const egress = source.egress
  if (!egress) return { mode: 'direct' as const, nodeId: null }
  return { mode: egress.mode, nodeId: egress.mode === 'node' ? egress.nodeId ?? null : null }
}

function sourceNodeCount(snapshot: CatalogSnapshot, source: Source) {
  return snapshot.nodes.filter(node => node.sourceIds.includes(source.id)).length
}

function sourceStatus(snapshot: CatalogSnapshot, source: Source) {
  return {
    id: source.id,
    name: nameWithoutUrl(source.name),
    enabled: source.enabled,
    egress: egressView(source),
    nodeCount: sourceNodeCount(snapshot, source),
    lastSuccessAt: source.lastSuccessAt ?? null,
    lastErrorCode: source.lastErrorCode ?? null,
    httpStatus: source.sync?.httpStatus ?? null,
  }
}

function sourceStatuses(snapshot: CatalogSnapshot) {
  return snapshot.sources.map(source => sourceStatus(snapshot, source))
}

function groupCounts(snapshot: CatalogSnapshot) {
  return snapshot.groups.map(group => ({
    id: group.id,
    name: nameWithoutUrl(group.name),
    nodeCount: resolveGroupNodes(snapshot, group.id).length,
  }))
}

// Only the fields an operator needs to pick an egress node: no server, port,
// credentials, transport or raw variant ever leaves this function.
function egressCandidates(snapshot: CatalogSnapshot) {
  return snapshot.nodes
    .filter(node => node.enabled && isProxyEgressNode(node))
    .map(node => ({
      id: node.id,
      name: nameWithoutUrl(node.displayName),
      protocol: node.protocol,
      sourceIds: [...node.sourceIds],
      region: classifyCatalogName(node.displayName) ?? null,
    }))
}

async function wuyangVisibleNodeCount(db: D1Database) {
  const user = await db.prepare('SELECT id, username, enabled, deleted_at FROM users WHERE username=?')
    .bind(wuyangUsername).first<PlanUser>()
  if (!planUserEnabled(user)) return 0
  return new EntitlementResolver(db).countNodes(user, Date.now())
}

async function overview(env: OpsEnv) {
  const snapshot = await readCatalog(env)
  return {
    sources: sourceStatuses(snapshot),
    groups: groupCounts(snapshot),
    egressCandidates: egressCandidates(snapshot),
    wuyangVisibleNodeCount: await wuyangVisibleNodeCount(env.DB),
    totalNodes: snapshot.nodes.length,
  }
}

function requireSource(snapshot: CatalogSnapshot, id: SourceId, expectedName: string) {
  const source = snapshot.sources.find(item => item.id === id)
  if (!source) throw apiError(409, 'MISUB_SOURCE_NOT_FOUND', '来源不存在')
  if (source.name !== expectedName) throw apiError(409, 'MISUB_SOURCE_NAME_MISMATCH', '来源名称不符')
  return source
}

// The catalogue delete already drops the source from groups.sourceIds and
// finalizes groups, but match_rules.sourceRegions entries are opaque metadata
// and would otherwise keep pointing at a removed source.
function withoutSourceRegions(snapshot: CatalogSnapshot, sourceId: SourceId, now: string) {
  for (const group of snapshot.groups) {
    const rules = group.rules?.sourceRegions
    if (!rules?.some(rule => rule.sourceId === sourceId)) continue
    const kept = rules.filter(rule => rule.sourceId !== sourceId)
    group.rules = { ...group.rules, ...(kept.length > 0 && { sourceRegions: kept }) }
    if (kept.length === 0) delete group.rules.sourceRegions
    group.updatedAt = now
  }
  return snapshot
}

async function deleteMitce(env: OpsEnv) {
  const snapshot = await readCatalog(env)
  const source = snapshot.sources.find(item => item.id === mitceId)
  if (!source) return { alreadyAbsent: true as const, ...await overview(env) }
  if (source.name !== mitceName) throw apiError(409, 'MISUB_SOURCE_NAME_MISMATCH', '来源名称不符')
  await deleteCatalogSource(env, mitceId)
  const now = new Date().toISOString()
  const afterDelete = await readCatalog(env)
  if (afterDelete.groups.some(group => group.rules?.sourceRegions?.some(rule => rule.sourceId === mitceId))) {
    await writeCatalog(env, withoutSourceRegions(afterDelete, mitceId, now))
  }
  return { alreadyAbsent: false as const, ...await overview(env) }
}

function egressNode(snapshot: CatalogSnapshot, nodeId: string): Node {
  const node = snapshot.nodes.find(item => item.id === nodeId)
  if (!node) throw apiError(422, 'EGRESS_NODE_NOT_FOUND', '出口节点不存在')
  if (!isProxyEgressNode(node)) {
    throw apiError(422, 'EGRESS_NODE_UNSUPPORTED', `该节点协议不支持作为抓取出口，仅支持 ${[...PROXY_EGRESS_PROTOCOLS].join('、')} 节点`)
  }
  if (!node.enabled) throw apiError(422, 'EGRESS_NODE_DISABLED', '出口节点未启用')
  return node
}

async function muomiEgressState(env: OpsEnv) {
  const snapshot = await readCatalog(env)
  const source = requireSource(snapshot, muomiId, muomiName)
  return {
    sourceId: muomiId,
    egress: egressView(source),
    nodeCount: sourceNodeCount(snapshot, source),
    totalNodes: snapshot.nodes.length,
  }
}

async function setMuomiEgress(env: OpsEnv, nodeId: string) {
  const snapshot = await readCatalog(env)
  const source = requireSource(snapshot, muomiId, muomiName)
  if (source.type !== 'remote') throw apiError(409, 'CATALOG_SOURCE_TYPE_INVALID', '只有远程来源可以设置抓取出口')
  egressNode(snapshot, nodeId)
  const egress: SourceEgress = { mode: 'node', nodeId }
  if (source.egress?.mode === 'node' && source.egress.nodeId === nodeId) {
    return { changed: false, ...await muomiEgressState(env) }
  }
  // Reuse the admin egress path so node/protocol validation and the catalogue
  // write (with its revision guard) are exactly the ones the UI uses.
  await updateCatalogSourceEgress(env, muomiId, egress)
  return { changed: true, ...await muomiEgressState(env) }
}

async function syncMuomi(env: OpsEnv) {
  const snapshot = await readCatalog(env)
  const source = requireSource(snapshot, muomiId, muomiName)
  if (!source.enabled) throw apiError(409, 'CATALOG_SOURCE_DISABLED', '来源未启用')
  const result: SourceOperationResult = await refreshSource(env, muomiId, { requireEnabled: true })
  const current = await readCatalog(env)
  const synced = requireSource(current, muomiId, muomiName)
  const errorCode = result.success ? null : result.errorCode ?? synced.lastErrorCode ?? null
  return {
    sourceId: muomiId,
    syncStatus: result.success ? 'success' as const : 'failed' as const,
    errorCode,
    httpStatus: synced.sync?.httpStatus ?? null,
    sourceNodeCount: sourceNodeCount(current, synced),
    groups: groupCounts(current),
    wuyangVisibleNodeCount: await wuyangVisibleNodeCount(env.DB),
    totalNodes: current.nodes.length,
  }
}

export const authorizeMisubEgress: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!await authenticated(c.env.OPS_ONE_TIME_KEY, c.req.header('x-ops-secret'))) {
    return c.json({ error: { code: 'NOT_FOUND' } }, 404)
  }
  await next()
}

export const misubEgress: Handler<AppEnv> = async c => {
  const env = c.env
  try {
    const request = await readJson(c, requestSchema, 400, { includeValidationDetails: false })
    if (!await isModuleReady(env.DB, CATALOG_D1_READY_KEY)) throw apiError(503, 'CATALOG_D1_REQUIRED', '需要 D1 目录')
    switch (request.action) {
      case 'status':
        return c.json(await overview(env))
      case 'delete-mitce':
        return c.json(await deleteMitce(env))
      case 'set-muomi-egress':
        return c.json(await setMuomiEgress(env, request.nodeId))
      case 'sync-muomi':
        return c.json(await syncMuomi(env))
    }
  } catch (error) {
    if (error instanceof ApiError) return c.json({ error: { code: error.code } }, error.status)
    const code = catalogSyncErrorCode(error)
    return c.json({ error: { code } }, code === 'IMPORT_FAILED' ? 500 : 409)
  }
}
