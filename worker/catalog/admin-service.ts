import { retryRefreshSource, submitRefreshJob } from './refresh-jobs.js'
import { z } from 'zod'
import type { ActionContext } from '../admin/actions/registry.js'
import { logAudit } from '../admin/audit.js'
import { batchInput, reviewBatch } from '../delivery/subscription-batch.js'
import { activeGrant, approvalAddress, requestDigest } from '../plans/admin-runtime.js'
import { groupPlanReferences, plansUsingGroup } from '../plans/service.js'
import { apiError } from '../platform/api-error.js'
import { CLIENT_IDS, prepareClientRender, renderClient } from '../renderers/index.js'
import { detectImport } from '../import/detect.js'
import {
  CatalogImportError, cancelSourceSync, createSource, deleteSource, previewImportDiff, previewSourceSync,
  refreshSource, setSourceEgress, summarizeSources, syncPreviewIdentity, updateSource,
} from './import-service.js'
import { isProxyEgressNode } from './proxy-egress.js'
import { resolveGroupCandidates, resolveGroupNodes } from './groups.js'
import { MAX_NODES, readCatalog, writeCatalog } from './repository.js'
import { RemoteFetchError } from './remote.js'
import {
  catalogSnapshotSchema, groupIdSchema, groupRulesSchema, formatOverrideSchema, nodeIdSchema, nodeSchema,
  sourceIdSchema, tagsSchema, type Group, type Node, type SourceEgress,
} from './schema.js'

const sourceName = z.string().trim().min(1).max(128)
const headers = z.record(z.string(), z.string()).default({})
export const createSourceSchema = z.discriminatedUnion('type', [
  z.object({ type: z.enum(['manual', 'file']), name: sourceName, content: z.string().min(1), enabled: z.boolean().optional(), keepOnFailure: z.boolean().optional() }),
  z.object({ type: z.literal('remote'), name: sourceName, url: z.string().min(1), headers, formatOverride: formatOverrideSchema.optional(), refreshIntervalMinutes: z.number().int().positive(), enabled: z.boolean().optional(), keepOnFailure: z.boolean().optional() }),
])
export const updateSourceSchema = z.object({
  name: sourceName.optional(),
  enabled: z.boolean().optional(),
  keepOnFailure: z.boolean().optional(),
  content: z.string().min(1).optional(),
  url: z.string().min(1).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  refreshIntervalMinutes: z.number().int().positive().optional(),
  formatOverride: formatOverrideSchema.nullable().optional(),
}).refine((value) => Object.keys(value).length > 0, 'At least one field is required')
export const previewSchema = z.object({ content: z.string().min(1), sourceId: sourceIdSchema.optional() })
const nodeName = z.string().trim().min(1).max(256).refine((name) => !/[\r\n]/u.test(name))
const nodeConnectionSchema = nodeSchema.pick({
  protocol: true, port: true, credentials: true, tls: true, transport: true, plugin: true, extensions: true,
}).extend({
  server: z.string().trim().min(1).max(2048).regex(/^[^\s,=/]+$/u),
})
export const nodePatchSchema = nodeConnectionSchema.partial().extend({
  displayName: nodeName.optional(),
  enabled: z.boolean().optional(),
  retained: z.boolean().optional(),
  order: z.number().int().nonnegative().optional(),
  tags: tagsSchema.optional(),
  region: z.string().trim().max(64).optional(),
}).refine((value) => Object.keys(value).length > 0, 'At least one field is required')
export const nodeCreateSchema = nodeConnectionSchema.partial().extend({
  originNodeId: nodeIdSchema.optional(),
  enabled: z.boolean().optional(),
  retained: z.boolean().optional(),
  tags: tagsSchema.optional(),
  region: z.string().trim().max(64).optional(),
  displayName: nodeName,
})
export const groupInputSchema = z.object({
  name: sourceName,
  sourceIds: z.array(sourceIdSchema),
  includedNodeIds: z.array(nodeIdSchema),
  excludedNodeIds: z.array(nodeIdSchema),
  nodeOrder: z.array(nodeIdSchema),
  rules: groupRulesSchema.optional(),
})
export const groupPreviewSchema = z.object({
  input: groupInputSchema, groupId: groupIdSchema.optional(),
  subscriptionId: z.string().max(128).optional(), client: z.enum(CLIENT_IDS),
})
const clientSchema = z.enum(CLIENT_IDS)
const MAX_CONTENT_BYTES = 5 * 1024 * 1024
const materialKey = (id: string) => `catalog-material:${id}`

export const catalogResult = z.looseObject({})

export function stageMaterial(env: Env, payload: unknown) {
  const materialRef = crypto.randomUUID()
  const encoded = JSON.stringify(payload)
  return env.DATA.put(materialKey(materialRef), encoded, { expirationTtl: 300 }).then(async () => ({
    materialRef,
    materialHash: await requestDigest(JSON.parse(encoded)),
  }))
}

export async function takeMaterial<T>(env: Env, materialRef: string, materialHash: string, schema: z.ZodType<T>) {
  const key = materialKey(materialRef)
  const raw = await env.DATA.get(key)
  if (!raw) throw apiError(409, 'VERSION_CONFLICT', '导入材料已失效，请重新提交')
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(raw)
  } catch {
    parsedJson = undefined
  }
  const matches = await requestDigest(parsedJson) === materialHash
  await env.DATA.delete(key)
  if (!matches) throw apiError(400, 'VALIDATION_FAILED', '操作参数无效')
  const parsed = schema.safeParse(parsedJson)
  if (!parsed.success) throw apiError(400, 'VALIDATION_FAILED', '操作参数无效')
  return parsed.data
}

function omitKeys<T extends Record<string, unknown>>(value: T, keys: readonly string[]) {
  const copy: Record<string, unknown> = { ...value }
  for (const key of keys) delete copy[key]
  return copy
}

async function stageSensitive<T extends Record<string, unknown>>(env: Env, input: T, secretKeys: readonly string[]) {
  const safe = omitKeys(input, secretKeys)
  if (!secretKeys.some((key) => input[key] !== undefined)) return safe
  return { ...safe, ...await stageMaterial(env, input) }
}

export function stageSourceCreate(env: Env, input: z.infer<typeof createSourceSchema>) {
  return stageMaterial(env, input).then((staged) => ({
    ...staged,
    type: input.type,
    name: input.name,
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    ...(input.keepOnFailure !== undefined ? { keepOnFailure: input.keepOnFailure } : {}),
    ...(input.type === 'remote' ? {
      refreshIntervalMinutes: input.refreshIntervalMinutes,
      ...(input.formatOverride !== undefined ? { formatOverride: input.formatOverride } : {}),
    } : {}),
  }))
}

export function stageSourceUpdate(env: Env, input: z.infer<typeof updateSourceSchema>) {
  return stageSensitive(env, input, ['content', 'url', 'headers'])
}

export function stageNodeCreate(env: Env, input: z.infer<typeof nodeCreateSchema>) {
  return stageMaterial(env, input).then((staged) => ({
    ...staged,
    displayName: input.displayName,
    ...(input.originNodeId !== undefined ? { originNodeId: input.originNodeId } : {}),
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    ...(input.retained !== undefined ? { retained: input.retained } : {}),
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
    ...(input.region !== undefined ? { region: input.region } : {}),
  }))
}

export function stageNodeUpdate(env: Env, input: z.infer<typeof nodePatchSchema>) {
  return stageSensitive(env, input, ['protocol', 'server', 'port', 'credentials', 'tls', 'transport', 'plugin', 'extensions'])
}

export function stageCatalogPreview(env: Env, input: z.infer<typeof previewSchema>) {
  return stageMaterial(env, input).then((staged) => ({
    ...staged,
    ...(input.sourceId !== undefined ? { sourceId: input.sourceId } : {}),
  }))
}

export async function auditCatalog(
  context: Pick<ActionContext, 'env' | 'principal' | 'grantId' | 'requestId'>,
  action: string,
  targetType: string,
  targetId: string | null,
  detail: Record<string, unknown> = {},
) {
  await logAudit(context.env.DB, context.principal.id, action, targetType, targetId, {
    ...detail,
    source: context.grantId ? 'mcp' : 'web',
    requestId: context.requestId,
    ...(context.grantId ? { grantId: context.grantId } : {}),
  })
}

function assertContentSize(content: string): void {
  if (new TextEncoder().encode(content).byteLength > MAX_CONTENT_BYTES) {
    throw apiError(413, 'CONTENT_TOO_LARGE', '导入内容超过大小限制')
  }
}

function mapCatalogError(error: unknown): never {
  if (error instanceof RemoteFetchError) {
    const message = error.code === 'REMOTE_CANCELLED' ? '同步已取消'
      : error.code === 'REMOTE_TIMEOUT' ? '同步请求超时，请检查来源响应后重试'
      : error.code === 'REMOTE_HTTP_ERROR' ? '来源返回 HTTP 错误，请检查地址和鉴权设置'
      : error.code === 'REMOTE_EGRESS_UNAVAILABLE' ? '抓取出口不可用：指定节点不存在、协议不受支持，或无法从触发请求解析用户实际访问节点'
      : '远程来源请求失败，请检查 HTTPS 地址和响应内容'
    throw apiError(422, error.code, message)
  }
  if (error instanceof CatalogImportError) {
    const status = error.code === 'CATALOG_SOURCE_NOT_FOUND' ? 404 : ['CATALOG_NODE_LIMIT', 'CATALOG_PREVIEW_STALE', 'CATALOG_SYNC_BUSY'].includes(error.code) ? 409 : error.code === 'CATALOG_SOURCE_TYPE_INVALID' ? 409 : 422
    const message = error.code === 'CATALOG_PREVIEW_STALE' ? '预览已过期或目录已变更，请重新预览'
      : error.code === 'CATALOG_SYNC_BUSY' ? '同步正在进行，请稍后重试'
      : error.code === 'IMPORT_ZERO_NODES' ? '未检测到可导入节点，请检查格式或修正解析错误后重试'
      : error.code === 'CATALOG_NODE_LIMIT' ? '节点数量超出上限，请清理节点后重试'
      : '目录操作未完成，请检查来源和输入后重试'
    throw apiError(status, error.code, message, error.warnings)
  }
  if (error instanceof Error && error.message === 'GROUP_NOT_FOUND') throw apiError(404, 'GROUP_NOT_FOUND', '分组不存在')
  throw error
}

async function run<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    mapCatalogError(error)
  }
}

function safeNode(node: Node) {
  return {
    id: node.id,
    protocol: node.protocol,
    displayName: node.displayName,
    server: node.server,
    port: node.port,
    tls: node.tls,
    transport: node.transport,
    sourceIds: node.sourceIds,
    originNodeId: node.originNodeId,
    tags: node.tags,
    region: node.region,
    originalName: node.originalName,
    regionLabel: node.regionLabel,
    regionLabelManual: node.regionLabelManual ?? false,
    lastSeenAt: node.lastSeenAt,
    missingSince: node.missingSince,
    enabled: node.enabled,
    retained: node.retained,
    order: node.order,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
  }
}

function safePreviewNode(node: { protocol: string; displayName: string; server: string; port: number; tls?: unknown; transport?: unknown }) {
  return {
    protocol: node.protocol,
    displayName: node.displayName,
    server: node.server,
    port: node.port,
    tls: node.tls,
    transport: node.transport,
  }
}

function validateReferences(snapshot: Awaited<ReturnType<typeof readCatalog>>, input: z.infer<typeof groupInputSchema>): void {
  const sources = new Set(snapshot.sources.map(({ id }) => id))
  const nodes = new Set(snapshot.nodes.map(({ id }) => id))
  if (
    input.sourceIds.some((id) => !sources.has(id)) ||
    input.includedNodeIds.some((id) => !nodes.has(id)) ||
    input.excludedNodeIds.some((id) => !nodes.has(id)) ||
    input.nodeOrder.some((id) => !nodes.has(id))
  ) {
    throw apiError(422, 'CATALOG_REFERENCE_INVALID', 'Catalog 引用无效')
  }
}

function requireRenderable(node: Node) {
  if (!CLIENT_IDS.some((client) => prepareClientRender(client, [{ ...node, enabled: true }]).outputNodes > 0)) {
    throw apiError(422, 'NODE_CONNECTION_INVALID', '请检查协议所需的连接参数')
  }
}

export async function listCatalog(env: Env) {
  const snapshot = await readCatalog(env)
  const sources = await summarizeSources(env, snapshot.sources)
  return {
    schemaVersion: snapshot.schemaVersion,
    revision: snapshot.revision,
    updatedAt: snapshot.updatedAt,
    sources,
    nodes: snapshot.nodes.map((node) => ({
      ...safeNode(node),
      duplicateAcrossSources: node.sourceIds.length > 1 || snapshot.nodes.some((other) => other.id !== node.id &&
        (other.sourceFingerprint ?? other.fingerprint) === (node.sourceFingerprint ?? node.fingerprint)
        && other.sourceIds.some((id) => !node.sourceIds.includes(id))),
    })),
    groups: snapshot.groups.map((group) => ({ ...group, resolvedNodeIds: resolveGroupNodes(snapshot, group.id).map(({ id }) => id) })),
  }
}

export async function previewCatalogContent(env: Env, input: z.infer<typeof previewSchema>) {
  assertContentSize(input.content)
  const result = await run(async () => detectImport(input.content))
  if (result.nodes.length === 0) throw apiError(422, 'IMPORT_ZERO_NODES', '未检测到可导入节点，请检查格式或修正解析错误后重试', result.warnings)
  const catalog = await readCatalog(env)
  const source = catalog.sources.find(({ id }) => id === input.sourceId)
  if (input.sourceId && !source) throw apiError(404, 'CATALOG_SOURCE_NOT_FOUND', '来源不存在')
  if (source?.type === 'remote') throw apiError(409, 'CATALOG_SOURCE_TYPE_INVALID', '请从远程来源发起同步预览')
  return {
    format: result.format,
    diff: await run(() => previewImportDiff(result, catalog, source?.id)),
    nodes: result.nodes.map(safePreviewNode),
    warnings: result.warnings,
  }
}

export async function createCatalogSource(env: Env, input: z.infer<typeof createSourceSchema>) {
  if (input.type !== 'remote') assertContentSize(input.content)
  return run(() => createSource(env, input.type === 'remote' ? { ...input, deferSync: true } : input))
}

export async function updateCatalogSource(env: Env, sourceId: string, input: z.infer<typeof updateSourceSchema>) {
  const id = sourceIdSchema.safeParse(sourceId)
  if (!id.success) throw apiError(404, 'CATALOG_SOURCE_NOT_FOUND', '来源不存在')
  if (input.content !== undefined) assertContentSize(input.content)
  return run(() => updateSource(env, id.data, input))
}

export function sourceRemovalPlan(snapshot: Awaited<ReturnType<typeof readCatalog>>, sourceId: string) {
  const source = snapshot.sources.find((item) => item.id === sourceId)
  if (!source) return null
  const removableNodeIds = snapshot.nodes.filter((node) => node.sourceIds.includes(source.id)
    && node.sourceIds.every((id) => id === source.id) && !node.retained).map((node) => node.id)
  return { sourceId: source.id, name: source.name, revision: snapshot.revision, removableNodeIds }
}

export async function deleteCatalogSource(env: Env, sourceId: string) {
  const id = sourceIdSchema.safeParse(sourceId)
  if (!id.success) throw apiError(404, 'CATALOG_SOURCE_NOT_FOUND', '来源不存在')
  await run(() => deleteSource(env, id.data))
  return { state: 'deleted' as const, sourceId: id.data }
}

export async function refreshCatalogSource(env: Env, sourceId: string, refreshJobId?: string, options: { clientIp?: string } = {}) {
  const id = sourceIdSchema.safeParse(sourceId)
  if (!id.success) throw apiError(404, 'CATALOG_SOURCE_NOT_FOUND', '来源不存在')
  if (refreshJobId !== undefined) {
    if (!z.uuid().safeParse(refreshJobId).success) throw apiError(400, 'REFRESH_JOB_INVALID', '拉取任务编号无效')
    return retryRefreshSource(env, refreshJobId, id.data, undefined, options.clientIp)
  }
  return run(() => previewSourceSync(env, id.data, { clientIp: options.clientIp }))
}

export async function updateCatalogSourceEgress(env: Env, sourceId: string, egress: SourceEgress | null) {
  const id = sourceIdSchema.safeParse(sourceId)
  if (!id.success) throw apiError(404, 'CATALOG_SOURCE_NOT_FOUND', '来源不存在')
  const snapshot = await readCatalog(env)
  const source = snapshot.sources.find((item) => item.id === id.data)
  if (!source) throw apiError(404, 'CATALOG_SOURCE_NOT_FOUND', '来源不存在')
  if (source.type !== 'remote') throw apiError(409, 'CATALOG_SOURCE_TYPE_INVALID', '只有远程来源可以设置抓取出口')
  if (egress?.mode === 'node') {
    const node = snapshot.nodes.find((item) => item.id === egress.nodeId)
    if (!node) throw apiError(422, 'EGRESS_NODE_NOT_FOUND', '出口节点不存在')
    if (!isProxyEgressNode(node)) {
      throw apiError(422, 'EGRESS_NODE_UNSUPPORTED', '该节点协议不支持作为抓取出口，仅支持 http、https、socks5 节点')
    }
  }
  return run(() => setSourceEgress(env, id.data, egress))
}

export function previewSourceDiff(env: Env, sourceId: string, options: { clientIp?: string } = {}) {
  return run(() => previewSourceSync(env, sourceId, { clientIp: options.clientIp }))
}

export function confirmSourceSync(env: Env, sourceId: string, previewId: string, options: { clientIp?: string } = {}) {
  return run(() => refreshSource(env, sourceId, { previewId, clientIp: options.clientIp }))
}

export async function cancelCatalogSync(env: Env, sourceId: string, previewId?: string) {
  return { cancelled: await run(() => cancelSourceSync(env, sourceId, previewId)) }
}

export async function listSourceSyncRuns(env: Env, sourceId: string) {
  const { results } = await env.DB.prepare(
    'SELECT id, started_at, finished_at, status, details FROM catalog_sync_runs WHERE source_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 20',
  ).bind(sourceId).all<{ id: string; started_at: string; finished_at: string; status: string; details: string }>()
  return { runs: results.map(({ details, ...runRow }) => {
    const { etag: _etag, ...safeDetails } = JSON.parse(details) as { etag?: unknown }
    return { ...runRow, details: safeDetails }
  }) }
}

export async function createCatalogNode(env: Env, input: z.infer<typeof nodeCreateSchema>) {
  const snapshot = await readCatalog(env)
  if (snapshot.nodes.length >= MAX_NODES) throw apiError(409, 'CATALOG_NODE_LIMIT', '已达到节点数量上限')
  const original = snapshot.nodes.find((node) => node.id === input.originNodeId)
  if (input.originNodeId && !original) throw apiError(404, 'CATALOG_NODE_NOT_FOUND', '节点不存在')
  const now = new Date().toISOString()
  const id = `node_${snapshot.nextNodeId}`
  const result = nodeSchema.safeParse({
    ...original, credentials: original?.credentials ?? {}, extensions: original?.extensions ?? {}, ...input,
    id, displayNameOverride: input.displayName, sourceFingerprint: undefined, fingerprint: `manual:${id}`,
    sourceIds: [], rawVariants: [], lastSeenAt: undefined, missingSince: undefined,
    enabled: input.enabled ?? true, retained: input.retained ?? true, order: Math.max(0, ...snapshot.nodes.map((node) => node.order)) + 1,
    createdAt: now, updatedAt: now,
  })
  if (!result.success) throw apiError(422, 'NODE_CONNECTION_INVALID', '请检查协议所需的连接参数')
  const node = result.data
  requireRenderable(node)
  await writeCatalog(env, { ...snapshot, nextNodeId: snapshot.nextNodeId + 1, nodes: [...snapshot.nodes, node] }, now)
  return { node: safeNode(node) }
}

export function projectNodeDetails(node: Node, reveal: boolean) {
  if (reveal) {
    return {
      credentials: node.credentials, tls: node.tls, transport: node.transport, plugin: node.plugin,
      extensions: node.extensions, rawVariants: node.rawVariants,
    }
  }
  return {
    nodeId: node.id,
    credentialFields: Object.keys(node.credentials),
    extensionFields: Object.keys(node.extensions),
    rawVariantCount: node.rawVariants.length,
    tls: node.tls !== undefined,
    transport: node.transport !== undefined,
    plugin: node.plugin !== undefined,
  }
}

export async function readNodeDetails(env: Env, nodeId: string, reveal: boolean) {
  const node = (await readCatalog(env)).nodes.find(({ id }) => id === nodeId)
  if (!node) throw apiError(404, 'CATALOG_NODE_NOT_FOUND', '节点不存在')
  return projectNodeDetails(node, reveal)
}

export async function renderNodeTest(env: Env, nodeId: string, client: z.infer<typeof clientSchema>, reveal: boolean) {
  const node = (await readCatalog(env)).nodes.find(({ id }) => id === nodeId)
  if (!node) throw apiError(404, 'CATALOG_NODE_NOT_FOUND', '节点不存在')
  const rendered = renderClient(client, [{ ...node, enabled: true }])
  if (reveal) return rendered
  return {
    client: rendered.client,
    contentType: rendered.contentType,
    fileName: rendered.fileName,
    inputNodes: rendered.inputNodes,
    outputNodes: rendered.outputNodes,
    skippedNodes: rendered.skippedNodes,
    bytes: new TextEncoder().encode(rendered.body).length,
  }
}

export async function updateCatalogNode(env: Env, nodeId: string, input: z.infer<typeof nodePatchSchema>) {
  const id = nodeIdSchema.safeParse(nodeId)
  if (!id.success) throw apiError(404, 'CATALOG_NODE_NOT_FOUND', '节点不存在')
  const snapshot = await readCatalog(env)
  const node = snapshot.nodes.find(({ id: currentId }) => currentId === id.data)
  if (!node) throw apiError(404, 'CATALOG_NODE_NOT_FOUND', '节点不存在')
  const updated = { ...node, ...input, displayNameOverride: input.displayName ?? node.displayNameOverride, updatedAt: new Date().toISOString() }
  if (Object.keys(nodeConnectionSchema.shape).some((key) => key in input)) requireRenderable(updated)
  const saved = await writeCatalog(env, { ...snapshot, nodes: snapshot.nodes.map((current) => current.id === id.data ? updated : current) }, updated.updatedAt)
  return { node: safeNode(saved.nodes.find(({ id: currentId }) => currentId === id.data)!) }
}

export async function previewCatalogGroup(env: Env, body: z.infer<typeof groupPreviewSchema>) {
  const { input, groupId, subscriptionId, client } = body
  const snapshot = await readCatalog(env)
  validateReferences(snapshot, input)
  if (groupId && !snapshot.groups.some((group) => group.id === groupId)) throw apiError(404, 'GROUP_NOT_FOUND', '分组不存在')
  const id = groupId ?? `grp_${snapshot.nextGroupId}`
  const now = new Date().toISOString()
  const current = snapshot.groups.find(item => item.id === groupId)
  const group = { id, createdAt: now, updatedAt: now, ...input,
    rules: { ...input.rules, sourceRegions: current?.rules?.sourceRegions } } satisfies Group
  const candidate = { ...snapshot, groups: [...snapshot.groups.filter((item) => item.id !== id), group],
    nextGroupId: groupId ? snapshot.nextGroupId : snapshot.nextGroupId + 1 }
  if (!catalogSnapshotSchema.safeParse(candidate).success) throw apiError(422, 'VALIDATION_FAILED', '输入校验失败')
  const matching = resolveGroupCandidates(candidate, group)
  const nodes = resolveGroupNodes(candidate, group.id)
  const prepared = prepareClientRender(client, nodes).render()
  const skipped = new Set(prepared.diagnostics.filter((item) => item.outcome === 'skipped').map((item) => item.nodeId))
  if (subscriptionId) throw apiError(404, 'SUBSCRIPTION_NOT_FOUND', '旧订阅已停用')
  return {
    matched: matching.length, disabled: matching.length - nodes.length,
    incompatible: nodes.length - prepared.outputNodes, outputNodes: prepared.outputNodes,
    nodes: nodes.filter((node) => !skipped.has(node.id)).map(({ id: nodeId, displayName }) => ({ id: nodeId, displayName })),
    affectedSubscriptions: groupId ? (await plansUsingGroup(env.DB, groupId)).filter(plan => plan.status !== 'archived').length : 0,
  }
}

export async function createCatalogGroup(env: Env, input: z.infer<typeof groupInputSchema>) {
  const snapshot = await readCatalog(env)
  validateReferences(snapshot, input)
  const now = new Date().toISOString()
  const group: Group = { id: `grp_${snapshot.nextGroupId}`, ...input, createdAt: now, updatedAt: now }
  const candidate = { ...snapshot, nextGroupId: snapshot.nextGroupId + 1, groups: [...snapshot.groups, group] }
  if (!catalogSnapshotSchema.safeParse(candidate).success) throw apiError(422, 'VALIDATION_FAILED', '输入校验失败')
  const saved = await writeCatalog(env, candidate, now)
  return { group: saved.groups.find(({ id }) => id === group.id) }
}

export async function updateCatalogGroup(env: Env, groupId: string, input: z.infer<typeof groupInputSchema>) {
  const id = groupIdSchema.safeParse(groupId)
  if (!id.success) throw apiError(404, 'GROUP_NOT_FOUND', '分组不存在')
  const snapshot = await readCatalog(env)
  const current = snapshot.groups.find(({ id: currentId }) => currentId === id.data)
  if (!current) throw apiError(404, 'GROUP_NOT_FOUND', '分组不存在')
  validateReferences(snapshot, input)
  const updated: Group = { ...current, ...input, rules: { ...input.rules, sourceRegions: current.rules?.sourceRegions }, updatedAt: new Date().toISOString() }
  const candidate = { ...snapshot, groups: snapshot.groups.map((group) => group.id === id.data ? updated : group) }
  if (!catalogSnapshotSchema.safeParse(candidate).success) throw apiError(422, 'VALIDATION_FAILED', '输入校验失败')
  const saved = await writeCatalog(env, candidate, updated.updatedAt)
  return { group: saved.groups.find(({ id: currentId }) => currentId === id.data) }
}

export async function readCatalogGroup(env: Env, groupId: string) {
  const id = groupIdSchema.safeParse(groupId)
  if (!id.success) throw apiError(404, 'GROUP_NOT_FOUND', '分组不存在')
  const snapshot = await readCatalog(env)
  const group = snapshot.groups.find(({ id: currentId }) => currentId === id.data)
  if (!group) throw apiError(404, 'GROUP_NOT_FOUND', '分组不存在')
  return { group: { ...group, resolvedNodeIds: resolveGroupNodes(snapshot, group.id).map(({ id: nodeId }) => nodeId) } }
}

export async function listGroupPlans(env: Env, groupId: string) {
  const id = groupIdSchema.safeParse(groupId)
  if (!id.success) throw apiError(404, 'GROUP_NOT_FOUND', '分组不存在')
  const snapshot = await readCatalog(env)
  if (!snapshot.groups.some(({ id: currentId }) => currentId === id.data)) throw apiError(404, 'GROUP_NOT_FOUND', '分组不存在')
  return { plans: await plansUsingGroup(env.DB, id.data) }
}

export async function deleteCatalogGroup(env: Env, groupId: string) {
  const id = groupIdSchema.safeParse(groupId)
  if (!id.success) throw apiError(404, 'GROUP_NOT_FOUND', '分组不存在')
  const snapshot = await readCatalog(env)
  if (!snapshot.groups.some(({ id: currentId }) => currentId === id.data)) throw apiError(404, 'GROUP_NOT_FOUND', '分组不存在')
  const references = await groupPlanReferences(env.DB, id.data)
  if (references.length) {
    const plans = references.map(({ plan }) => plan)
    const templates = references.filter(({ source, plan }) => source === 'template' && plan.status !== 'archived').length
    const activePlans = references.filter(({ source, plan }) => source === 'legacy_plan' && plan.status === 'enabled').length
    const parts = [`套餐 ${plans.map((plan) => plan.name).join('、')}`]
    if (templates) parts.push(`${templates} 个订阅模板`)
    if (activePlans) parts.push(`${activePlans} 个启用的旧计划`)
    throw apiError(409, 'GROUP_IN_USE', `请先解除引用：${parts.join('，')}`, {
      subscriptions: 0, templates, activePlans, plans,
    })
  }
  await writeCatalog(env, { ...snapshot, groups: snapshot.groups.filter(({ id: currentId }) => currentId !== id.data) })
  return { state: 'deleted' as const, groupId: id.data }
}

export { submitRefreshJob }

const catalogApprovals = new Set(['catalog_sources_delete', 'catalog_sources_confirm_sync_create', 'compile_jobs_batch_create'])
const grantStillValid = `EXISTS (SELECT 1 FROM mcp_grants g WHERE g.id=mcp_approvals.grant_id AND g.admin_id=? AND g.session_version=?
  AND g.revision=mcp_approvals.grant_revision AND g.revoked_at IS NULL AND g.paused_at IS NULL AND g.expires_at>?)
  AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`

type ApprovalActor = { id: string; sessionVersion: number }
type ApprovalRow = {
  id: string; actionId: string; targetId: string; targetVersion: string; expiresAt: number; approvedAt: number | null
  consumedAt: number | null; snapshotJson: string | null; client: string
}

async function approvalRow(env: Env, approvalId: string, adminId: string) {
  const row = await env.DB.prepare(`SELECT a.id, a.action_id AS actionId, a.target_id AS targetId,
    a.target_version AS targetVersion, a.expires_at AS expiresAt, a.approved_at AS approvedAt,
    a.consumed_at AS consumedAt, a.snapshot_json AS snapshotJson, g.client_id AS client
    FROM mcp_approvals a JOIN mcp_grants g ON g.id=a.grant_id
    WHERE a.id=? AND g.admin_id=?`).bind(approvalId, adminId).first<ApprovalRow>()
  if (!row || !catalogApprovals.has(row.actionId) || row.consumedAt !== null) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
  return row
}

function snapshotOf<T>(row: ApprovalRow): T {
  if (!row.snapshotJson) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
  return JSON.parse(row.snapshotJson) as T
}

export async function openCatalogApproval(
  context: ActionContext, actionId: string, targetId: string, digest: string, version: string, snapshot: unknown,
) {
  const grant = await activeGrant(context.env.DB, context.grantId, context.grantRevision)
  const approvalId = crypto.randomUUID()
  const expiresAt = Date.now() + 600_000
  await context.env.DB.prepare(`INSERT INTO mcp_approvals
    (id, grant_id, action_id, target_id, parameter_digest, target_version, grant_revision, expires_at, snapshot_json)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(approvalId, context.grantId, actionId, targetId, digest, version, grant.revision, expiresAt, JSON.stringify(snapshot)).run()
  return { approvalId, approvalUrl: approvalAddress(grant.resource, approvalId), expiresAt }
}

export async function readCatalogApprovalView(env: Env, approvalId: string, adminId: string) {
  const row = await approvalRow(env, approvalId, adminId)
  const base = { id: row.id, actionId: row.actionId, client: row.client, expiresAt: row.expiresAt, approvedAt: row.approvedAt }
  if (row.actionId === 'catalog_sources_delete') {
    const snapshot = snapshotOf<{ name: string; removableNodeIds: string[] }>(row)
    const catalog = await readCatalog(env)
    const live = sourceRemovalPlan(catalog, row.targetId)
    if (!live || String(live.revision) !== row.targetVersion) throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
    return { ...base, sourceId: row.targetId, sourceName: live.name, revision: live.revision,
      removableNodes: snapshot.removableNodeIds.length,
      impact: '删除来源，并移除仅由该来源提供且未保留的节点' }
  }
  if (row.actionId === 'catalog_sources_confirm_sync_create') {
    const snapshot = snapshotOf<{ previewId: string }>(row)
    const preview = await syncPreviewIdentity(env, snapshot.previewId)
    const catalog = await readCatalog(env)
    if (!preview || preview.sourceId !== row.targetId || String(catalog.revision) !== row.targetVersion || preview.revision !== catalog.revision) {
      throw apiError(404, 'OBJECT_NOT_FOUND', '审批不存在')
    }
    return { ...base, sourceId: row.targetId, previewId: snapshot.previewId, revision: catalog.revision,
      impact: '按预览提交来源同步，目录版本变化后需要重新预览' }
  }
  const snapshot = snapshotOf<{ selected: number; affected: number; missing: number }>(row)
  return { ...base, count: snapshot.selected, affected: snapshot.affected, missing: snapshot.missing,
    impact: '按预览提交批量订阅变更，未完成项可取消' }
}

export async function confirmCatalogApproval(env: Env, approvalId: string, actor: ApprovalActor) {
  const now = Date.now()
  const row = await approvalRow(env, approvalId, actor.id)
  if (row.approvedAt !== null || row.expiresAt <= now) throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
  if (row.actionId === 'catalog_sources_delete') {
    const catalog = await readCatalog(env)
    const live = sourceRemovalPlan(catalog, row.targetId)
    if (!live || String(live.revision) !== row.targetVersion) throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
  } else if (row.actionId === 'catalog_sources_confirm_sync_create') {
    const snapshot = snapshotOf<{ previewId: string }>(row)
    const preview = await syncPreviewIdentity(env, snapshot.previewId)
    const catalog = await readCatalog(env)
    if (!preview || preview.sourceId !== row.targetId || String(catalog.revision) !== row.targetVersion || preview.revision !== catalog.revision) {
      throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
    }
  } else {
    const snapshot = snapshotOf<{ ids: string[]; operation: unknown; previewId: string; fingerprint: string }>(row)
    const parsed = batchInput.safeParse({ ids: snapshot.ids, operation: snapshot.operation })
    if (!parsed.success) throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
    const reviewed = await reviewBatch(env, parsed.data, actor.id, snapshot.previewId)
    if (reviewed.preview.fingerprint !== snapshot.fingerprint || snapshot.fingerprint !== row.targetVersion) {
      throw apiError(409, 'VERSION_CONFLICT', '目标或授权已变化，请重新预览')
    }
  }
  const result = await env.DB.prepare(`UPDATE mcp_approvals SET approved_at=?,approved_by=?
    WHERE id=? AND action_id=? AND approved_at IS NULL AND consumed_at IS NULL AND expires_at>?
    AND ${grantStillValid}`).bind(now, actor.id, approvalId, row.actionId, now, actor.id, actor.sessionVersion, now).run()
  if (!result.meta.changes) throw apiError(409, 'APPROVAL_EXPIRED', '审批已失效，请重新预览')
}
