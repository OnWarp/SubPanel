import { cloneSnapshot, snapshotUsesD1 } from '../db/module-switch.js'
import { ApiError } from '../platform/api-error.js'
import {
  type CatalogSnapshot,
  type EncryptedValue,
  type ImportFormat,
  type formatOverrideSchema,
  type Source,
  type SourceEgress,
  type SourceId,
  type Node,
  type NodeId,
  type SourceWarning,
} from './schema.js'
import type { DataEnv } from '../db/module-switch.js'
import { MAX_NODES, readCatalog, writeCatalog, writeCatalogEdit } from './repository.js'
import { fetchRemoteTextWithPolicy, remoteFetchOrigins } from './egress-policy.js'
import { fetchRemoteTextWithMetadata, RemoteFetchError, validateRemoteHeaders, validateRemoteUrl } from './remote.js'
import { createProxyEgressFetcher, isProxyEgressNode, resolveUserEgressNode, type EgressConnect } from './proxy-egress.js'
import {
  decryptText,
  encryptText,
  getOrCreateCryptoMaterial,
  readCryptoMaterial,
} from '../platform/crypto.js'
import { liveSourceNodeCount, observeSourceSync } from './source-freshness.js'
import { importWithFormat } from '../import/detect.js'
import {
  applyRenameRule, defaultInboundFilter, isFilteredNodeName, partitionFilteredNodes, regionLabelForName,
  type InboundFilter, type RenameRule,
} from './node-rules.js'
import { fingerprintNode } from '../import/fingerprint.js'
import type { ImportResult, ParsedNode } from '../import/model.js'

export type CreateSourceInput =
  | { type: 'manual' | 'file'; name: string; content: string; enabled?: boolean; keepOnFailure?: boolean }
  | {
    type: 'remote'
    name: string
    url: string
    headers?: Record<string, string>
    formatOverride?: FormatOverride
    deferSync?: boolean
    refreshIntervalMinutes: number
    enabled?: boolean
    keepOnFailure?: boolean
  }

type FormatOverride = (typeof formatOverrideSchema.options)[number]

export type ImportServiceOptions = {
  now?: string
  fetcher?: typeof fetch
  previewId?: string
  refreshJobId?: string
  refreshAttemptId?: string
  retry?: boolean
  requireEnabled?: boolean
  // Client address of the triggering request; only used to resolve a
  // "user access node" egress and never used as a fetch target.
  clientIp?: string
  connect?: EgressConnect
}

export type SourceSummary = {
  id: SourceId
  name: string
  type: Source['type']
  enabled: boolean
  keepOnFailure: boolean
  refreshIntervalMinutes?: number
  detectedFormat?: ImportFormat
  sync?: Source['sync']
  warnings: SourceWarning[]
  lastAttemptAt?: string
  lastSuccessAt?: string
  lastErrorCode?: string
  remoteHost?: string
  egress?: SourceEgress
  inboundFilter: InboundFilter
  inboundRename?: RenameRule
  lastFilteredCount?: number
  lastFilteredNames?: string[]
  createdAt: string
  updatedAt: string
}

export type SourceOperationResult = {
  success: boolean
  source: SourceSummary
  warning?: string
  errorCode?: string
  changes?: { added: number; updated: number; removed: number }
  filtered?: number
  durationMs?: number
  lastSuccessAt?: string
}

export type UpdateSourceInput = {
  name?: string
  enabled?: boolean
  keepOnFailure?: boolean
  content?: string
  url?: string
  headers?: Record<string, string>
  refreshIntervalMinutes?: number
  formatOverride?: FormatOverride | null
}

type ImportErrorCode =
  | 'CATALOG_SOURCE_INVALID'
  | 'CATALOG_SOURCE_NOT_FOUND'
  | 'CATALOG_SOURCE_TYPE_INVALID'
  | 'CATALOG_NODE_LIMIT'
  | 'IMPORT_ZERO_NODES'
  | 'UNSUPPORTED_IMPORT_FORMAT'
  | 'IMPORT_FAILED'
  | 'SOURCE_CHANGED'
  | 'CATALOG_SYNC_BUSY'
  | 'CATALOG_PREVIEW_STALE'

export class CatalogImportError extends Error {
  readonly code: ImportErrorCode
  readonly warnings?: SourceWarning[]
  httpStatus?: number

  constructor(code: ImportErrorCode, warnings?: SourceWarning[]) {
    super(code)
    this.name = 'CatalogImportError'
    this.code = code
    this.warnings = warnings
  }
}

function fail(code: ImportErrorCode): never {
  throw new CatalogImportError(code)
}

function safeImportResult(content: string, format?: ImportFormat): ImportResult {
  let result: ImportResult
  try {
    result = importWithFormat(content, format)
  } catch (error) {
    if (error instanceof Error && error.message === 'UNSUPPORTED_IMPORT_FORMAT') fail('UNSUPPORTED_IMPORT_FORMAT')
    fail('IMPORT_FAILED')
  }
  if (result.nodes.length === 0) throw new CatalogImportError('IMPORT_ZERO_NODES', result.warnings)
  return result
}

export function catalogSyncErrorCode(error: unknown): string {
  if (error instanceof RemoteFetchError || error instanceof CatalogImportError) return error.code
  if (error instanceof Error && error.message === 'UNSUPPORTED_IMPORT_FORMAT') return 'UNSUPPORTED_IMPORT_FORMAT'
  return 'IMPORT_FAILED'
}

function sourceById(snapshot: CatalogSnapshot, sourceId: string): Source {
  const source = snapshot.sources.find(({ id }) => id === sourceId)
  if (!source) fail('CATALOG_SOURCE_NOT_FOUND')
  return source
}

// Fetch a remote source through its configured egress: direct (default, the
// strict allowlist + in-process gateway path), a chosen proxy node, or the
// triggering request's actual access node. Proxy egress keeps the same target
// validation, DoH verification, timeout, size cap and per-hop redirect
// revalidation as direct fetches.
async function fetchSourceText(
  snapshot: CatalogSnapshot,
  source: Source,
  request: { url: string; headers: Record<string, string> },
  options: ImportServiceOptions,
  signal: AbortSignal,
) {
  const egress = source.egress
  if (!egress || egress.mode === 'direct') {
    return fetchRemoteTextWithPolicy(request, options.fetcher, undefined, signal)
  }
  const fetcher = options.fetcher ?? fetch
  let node: Node | undefined
  if (egress.mode === 'node') {
    node = snapshot.nodes.find(candidate => candidate.id === egress.nodeId)
    if (!node || !isProxyEgressNode(node) || !node.enabled) throw new RemoteFetchError('REMOTE_EGRESS_UNAVAILABLE')
  } else {
    node = await resolveUserEgressNode(snapshot.nodes, options.clientIp, fetcher, signal)
    if (!node) throw new RemoteFetchError('REMOTE_EGRESS_UNAVAILABLE')
  }
  const proxy = createProxyEgressFetcher(node, { fetcher, connect: options.connect })
  return fetchRemoteTextWithMetadata(request, fetcher, undefined, signal, undefined, {
    origins: remoteFetchOrigins(), proxy,
  })
}

export async function setSourceEgress(
  env: DataEnv,
  sourceId: string,
  egress: SourceEgress | null,
  options: ImportServiceOptions = {},
): Promise<SourceOperationResult> {
  const now = options.now ?? new Date().toISOString()
  const snapshot = await readCatalog(env)
  const current = sourceById(snapshot, sourceId)
  if (current.type !== 'remote') fail('CATALOG_SOURCE_TYPE_INVALID')
  const source: Source = { ...current, egress: egress ?? undefined, updatedAt: now }
  const saved = await writeCatalogEdit(env, snapshot, { source }, now)
  return { success: true, source: summarizeSource(sourceById(saved, current.id)) }
}

function maskRemoteHost(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/gu, '')
    if (host.includes(':') || /^\d+(?:\.\d+){3}$/u.test(host)) return '***'
    const labels = host.split('.')
    labels[0] = labels[0] ? `${labels[0][0]}***` : '***'
    return labels.join('.')
  } catch {
    return undefined
  }
}

export function summarizeSource(source: Source, remoteUrl?: string): SourceSummary {
  const { etag: _etag, ...sync } = source.sync ?? {}
  return {
    id: source.id,
    name: source.name,
    type: source.type,
    enabled: source.enabled,
    keepOnFailure: source.keepOnFailure,
    refreshIntervalMinutes: source.refreshIntervalMinutes,
    detectedFormat: source.detectedFormat,
    sync: source.sync ? sync : undefined,
    warnings: source.warnings,
    lastAttemptAt: source.lastAttemptAt,
    lastSuccessAt: source.lastSuccessAt,
    lastErrorCode: source.lastErrorCode,
    remoteHost: maskRemoteHost(remoteUrl),
    egress: source.egress,
    inboundFilter: source.inboundFilter ?? defaultInboundFilter(),
    inboundRename: source.inboundRename,
    lastFilteredCount: source.lastFilteredCount,
    lastFilteredNames: source.lastFilteredNames,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
  }
}

export async function summarizeSources(env: DataEnv, sources: Source[]): Promise<SourceSummary[]> {
  const remoteSources = sources.filter((source) => source.type === 'remote' && source.encryptedUrl)
  let material: Awaited<ReturnType<typeof readCryptoMaterial>> | null = null
  if (remoteSources.length > 0) {
    try {
      material = await readCryptoMaterial(env.DATA)
    } catch (error) {
      if (!(error instanceof Error && (error.message === 'Crypto material is missing' || error.message === 'Crypto material is corrupt'))) throw error
    }
  }
  return Promise.all(sources.map(async (source) => {
    if (!material || source.type !== 'remote' || !source.encryptedUrl) return summarizeSource(source)
    try {
      return summarizeSource(source, await decryptText(source.encryptedUrl, material.encryptionKey))
    } catch {
      return summarizeSource(source)
    }
  }))
}

type RenamedParsedNode = ParsedNode & { originalName: string }

async function groupParsedVariants<T extends ParsedNode>(nodes: T[]) {
  const entries = await Promise.all(nodes.map(async (node) => ({ node, fingerprint: await fingerprintNode(node) })))
  const groups = new Map<string, T[]>()
  for (const { node, fingerprint } of entries) {
    const variants = groups.get(fingerprint) ?? []
    if (!variants.some(({ format, raw }) => format === node.format && raw === node.raw)) variants.push(node)
    groups.set(fingerprint, variants)
  }
  return groups
}

async function collectFilteredNodes(
  filtered: ParsedNode[],
  filter: InboundFilter,
  existing: Node[],
  sourceId?: SourceId,
) {
  const ids = new Set<NodeId>()
  const names = new Set(filtered.map((node) => node.displayName.slice(0, 256)))
  if (sourceId && filter.enabled) {
    const fingerprints = new Set(await Promise.all(filtered.map(fingerprintNode)))
    const prefix = `${sourceId}:`
    for (const node of existing) {
      const hasSourcePrefix = node.fingerprint.startsWith(prefix)
      // Previously detached retained nodes can still be identified by this prefix.
      if (!node.sourceIds.includes(sourceId) && !(node.sourceIds.length === 0 && hasSourcePrefix)) continue
      const name = node.originalName ?? node.displayName
      const fingerprint = node.fingerprint.replace(/^src_[1-9]\d*:/u, '').replace(/:node_[1-9]\d*$/u, '')
      if (!isFilteredNodeName(name, filter) && !fingerprints.has(fingerprint)
        && !(node.sourceFingerprint && fingerprints.has(node.sourceFingerprint))) continue
      ids.add(node.id)
      names.add(name.slice(0, 256))
    }
  }
  return { ids, names: [...names].slice(0, 64) }
}

async function applyImport(
  snapshot: CatalogSnapshot,
  sourceId: SourceId,
  nodes: ParsedNode[],
  now: string,
  variants?: Map<string, RenamedParsedNode[]>,
): Promise<CatalogSnapshot> {
  const next = cloneSnapshot(snapshot)
  const source = sourceById(next, sourceId)
  const filter = source.inboundFilter ?? defaultInboundFilter()
  const { kept, filtered } = partitionFilteredNodes(nodes, filter)
  const cleanup = await collectFilteredNodes(filtered, filter, next.nodes, sourceId)
  source.lastFilteredNames = cleanup.names
  source.lastFilteredCount = cleanup.names.length
  const renamed = kept.map(node => ({
    ...node,
    originalName: node.displayName,
    displayName: applyRenameRule(node.displayName, source.inboundRename, { source: source.name }),
  }))
  const variantsByFingerprint = variants ?? await groupParsedVariants(renamed)
  const seen = new Set(variantsByFingerprint.keys())
  const byFingerprint = new Map(next.nodes
    .filter((node) => !cleanup.ids.has(node.id)
      && (node.sourceIds.includes(sourceId)
        || (node.sourceIds.length === 0 && node.fingerprint.startsWith(`${sourceId}:`))))
    .map((node) => [node.sourceFingerprint ?? node.fingerprint, node]))
  const storedFingerprints = new Set(next.nodes
    .filter((node) => !cleanup.ids.has(node.id) || node.sourceIds.some((id) => id !== sourceId))
    .map((node) => node.fingerprint))
  const remote = sourceById(snapshot, sourceId).type === 'remote'
  let maxOrder = next.nodes.reduce((maximum, node) => Math.max(maximum, node.order), 0)
  for (const [fingerprint, parsedVariants] of variantsByFingerprint) {
    const parsed = parsedVariants[0]
    const rawVariants = parsedVariants.map((variant) => ({
      sourceId,
      format: variant.format,
      raw: variant.raw,
      extensions: variant.extensions,
    }))
    let existing = byFingerprint.get(fingerprint)
    let originNodeId: NodeId | undefined
    if (existing && existing.sourceIds.length > 1) {
      originNodeId = existing.id
      existing.sourceIds = existing.sourceIds.filter((id) => id !== sourceId)
      existing.rawVariants = existing.rawVariants.filter((variant) => variant.sourceId !== sourceId)
      existing = undefined
    }
    if (existing) {
      if (!existing.sourceFingerprint && existing.updatedAt !== existing.createdAt) existing.displayNameOverride ??= existing.displayName
      existing.sourceFingerprint = fingerprint
      existing.originNodeId ??= existing.id
      existing.displayName = existing.displayNameOverride ?? parsed.displayName
      existing.originalName = parsed.originalName
      if (!existing.regionLabelManual) {
        existing.regionLabel = regionLabelForName(parsed.originalName) ?? regionLabelForName(parsed.displayName)
      }
      existing.region ??= existing.regionLabel
      if (!existing.sourceIds.includes(sourceId)) existing.sourceIds.push(sourceId)
      existing.lastSeenAt = now
      existing.missingSince = undefined
      existing.rawVariants = [
        ...existing.rawVariants.filter((variant) => variant.sourceId !== sourceId),
        ...rawVariants,
      ]
      existing.updatedAt = now
      continue
    }

    maxOrder += 1
    const regionLabel = regionLabelForName(parsed.originalName) ?? regionLabelForName(parsed.displayName)
    const id = `node_${next.nextNodeId}` as const
    const sourceKey = `${sourceId}:${fingerprint}`
    // A shared node may keep this storage key after the current source detaches.
    const storageKey = storedFingerprints.has(sourceKey) ? `${sourceKey}:${id}` : sourceKey
    const node = {
      id,
      protocol: parsed.protocol,
      displayName: parsed.displayName,
      originalName: parsed.originalName,
      regionLabel,
      region: regionLabel,
      server: parsed.server,
      port: parsed.port,
      credentials: parsed.credentials,
      tls: parsed.tls,
      transport: parsed.transport,
      plugin: parsed.plugin,
      extensions: parsed.extensions,
      fingerprint: storageKey,
      sourceFingerprint: fingerprint,
      originNodeId: originNodeId ?? id,
      lastSeenAt: now,
      sourceIds: [sourceId],
      rawVariants,
      enabled: true,
      retained: false,
      order: maxOrder,
      createdAt: now,
      updatedAt: now,
    }
    if (originNodeId) {
      const original = next.nodes.find(({ id }) => id === originNodeId)!
      Object.assign(node, {
        order: original.order,
        enabled: original.enabled,
        retained: original.retained,
        displayName: original.displayNameOverride ?? original.displayName,
        displayNameOverride: original.displayNameOverride,
        tags: original.tags,
        region: original.region,
        originalName: original.originalName ?? node.originalName,
        regionLabel: original.regionLabel ?? node.regionLabel,
        regionLabelManual: original.regionLabelManual,
      })
    }
    next.nextNodeId += 1
    next.nodes.push(node)
    byFingerprint.set(fingerprint, node)
  }

  const deletedIds = new Set<string>()
  next.nodes = next.nodes.filter((node) => {
    const isFiltered = cleanup.ids.has(node.id)
    if (!isFiltered && (seen.has(node.sourceFingerprint ?? node.fingerprint) || !node.sourceIds.includes(sourceId))) return true
    if (!isFiltered && remote && node.sourceIds.length === 1) {
      node.missingSince ??= now
      if (Date.parse(now) - Date.parse(node.missingSince) < 24 * 60 * 60_000) return true
    }
    node.sourceIds = node.sourceIds.filter((id) => id !== sourceId)
    node.missingSince = undefined
    node.rawVariants = node.rawVariants.filter((variant) => variant.sourceId !== sourceId)
    node.updatedAt = now
    if (node.sourceIds.length > 0 || (node.retained && !isFiltered)) return true
    deletedIds.add(node.id)
    return false
  })
  if (next.nodes.length > MAX_NODES) fail('CATALOG_NODE_LIMIT')
  return next
}

function replaceSource(snapshot: CatalogSnapshot, source: Source): CatalogSnapshot {
  return {
    ...snapshot,
    sources: snapshot.sources.map((current) => current.id === source.id ? source : current),
  }
}

function newSourceId(snapshot: CatalogSnapshot): SourceId {
  return `src_${snapshot.nextSourceId}` as SourceId
}

function normalizedName(name: string): string {
  const result = name.trim()
  if (!result || result.length > 128) fail('CATALOG_SOURCE_INVALID')
  return result
}

export async function createSource(
  env: DataEnv,
  input: CreateSourceInput,
  options: ImportServiceOptions = {},
): Promise<SourceOperationResult> {
  const now = options.now ?? new Date().toISOString()
  const snapshot = await readCatalog(env)
  const id = newSourceId(snapshot)
  const name = normalizedName(input.name)

  if (input.type !== 'remote') {
    const parsed = safeImportResult(input.content)
    const material = await getOrCreateCryptoMaterial(env.DATA)
    const source: Source = {
      id,
      name,
      type: input.type,
      enabled: input.enabled ?? true,
      keepOnFailure: input.keepOnFailure ?? true,
      encryptedContent: await encryptText(input.content, material.encryptionKey),
      detectedFormat: parsed.format,
      warnings: parsed.warnings,
      lastAttemptAt: now,
      lastSuccessAt: now,
      createdAt: now,
      updatedAt: now,
    }
    const withSource = { ...snapshot, nextSourceId: snapshot.nextSourceId + 1, sources: [...snapshot.sources, source] }
    const saved = await writeCatalog(env, await applyImport(withSource, id, parsed.nodes, now), now)
    return { success: true, source: summarizeSource(sourceById(saved, id)) }
  }

  if (!Number.isInteger(input.refreshIntervalMinutes) || input.refreshIntervalMinutes <= 0 || input.refreshIntervalMinutes % 15 !== 0) {
    fail('CATALOG_SOURCE_INVALID')
  }
  const safeUrl = validateRemoteUrl(input.url).href
  const safeHeaders = validateRemoteHeaders(input.headers ?? {})
  const material = await getOrCreateCryptoMaterial(env.DATA)
  let source: Source = {
    id,
    name,
    type: 'remote',
    enabled: input.enabled ?? true,
    keepOnFailure: input.keepOnFailure ?? true,
    sync: input.formatOverride ? { formatOverride: input.formatOverride } : undefined,
    encryptedUrl: await encryptText(safeUrl, material.encryptionKey),
    encryptedHeaders: await encryptText(JSON.stringify(safeHeaders), material.encryptionKey),
    refreshIntervalMinutes: input.refreshIntervalMinutes,
    warnings: [],
    lastAttemptAt: now,
    createdAt: now,
    updatedAt: now,
  }
  let next: CatalogSnapshot = { ...snapshot, nextSourceId: snapshot.nextSourceId + 1, sources: [...snapshot.sources, source] }
  if (input.deferSync) {
    delete source.lastAttemptAt
    const saved = await writeCatalog(env, next, now)
    return { success: true, source: summarizeSource(sourceById(saved, id), safeUrl) }
  }
  let success = false
  const started = Date.now()
  try {
    const result = await boundedSourceSync(env, id, async (signal, checkCancelled) => {
      const response = await fetchSourceText(snapshot, source, { url: safeUrl, headers: safeHeaders }, options, signal)
      await checkCancelled()
      return response
    })
    if (result.notModified) fail('IMPORT_FAILED')
    const { text: content } = result
    const parsed = safeImportResult(content, input.formatOverride)
    source = {
      ...source,
      encryptedContent: await encryptText(content, material.encryptionKey),
      detectedFormat: parsed.format,
      warnings: parsed.warnings,
      lastSuccessAt: now,
      lastErrorCode: undefined,
      sync: { ...source.sync, consecutiveFailures: 0, httpStatus: result.status,
        durationMs: Date.now() - started },
    }
    next = await applyImport(replaceSource(next, source), id, parsed.nodes, now)
    success = true
  } catch (error) {
    if (error instanceof CatalogImportError && error.code === 'CATALOG_SYNC_BUSY') throw error
    source = { ...source, lastErrorCode: catalogSyncErrorCode(error), sync: failureMetadata(source, error, now, started) }
    next = replaceSource(next, source)
  }
  const saved = await writeCatalog(env, next, now)
  await recordRun(env, id, now, success ? 'success' : 'failed', {
    ...source.sync, format: source.detectedFormat, errorCode: source.lastErrorCode,
    added: next.nodes.filter((node) => node.sourceIds.includes(id)).length,
  })
  return { success, source: summarizeSource(sourceById(saved, id), safeUrl) }
}

export async function replaceSourceContent(
  env: DataEnv,
  sourceId: string,
  content: string,
  options: ImportServiceOptions = {},
): Promise<SourceOperationResult> {
  const now = options.now ?? new Date().toISOString()
  const snapshot = await readCatalog(env)
  const current = sourceById(snapshot, sourceId)
  if (current.type === 'remote') fail('CATALOG_SOURCE_TYPE_INVALID')
  const material = await readCryptoMaterial(env.DATA)
  const parsed = safeImportResult(content)
  const source: Source = {
    ...current,
    encryptedContent: await encryptText(content, material.encryptionKey),
    detectedFormat: parsed.format,
    warnings: parsed.warnings,
    lastAttemptAt: now,
    lastSuccessAt: now,
    lastErrorCode: undefined,
    updatedAt: now,
  }
  const { saved } = await commitRefresh(env, snapshot, current, source, now, undefined, parsed.nodes)
  return { success: true, source: summarizeSource(sourceById(saved, current.id)) }
}

export async function updateSource(
  env: DataEnv,
  sourceId: string,
  input: UpdateSourceInput,
  options: ImportServiceOptions = {},
): Promise<SourceOperationResult> {
  const now = options.now ?? new Date().toISOString()
  const snapshot = await readCatalog(env)
  const current = sourceById(snapshot, sourceId)
  const name = input.name === undefined ? current.name : normalizedName(input.name)
  let source: Source = {
    ...current,
    name,
    enabled: input.enabled ?? current.enabled,
    keepOnFailure: input.keepOnFailure ?? current.keepOnFailure,
    updatedAt: now,
  }
  let imported: ParsedNode[] | undefined

  if (current.type === 'remote') {
    if (input.content !== undefined) fail('CATALOG_SOURCE_TYPE_INVALID')
    if (input.formatOverride !== undefined) source.sync = { ...source.sync, formatOverride: input.formatOverride ?? undefined }
    if (source.sync && (input.url || input.headers || input.formatOverride !== undefined || (!current.enabled && input.enabled === true))) {
      source.sync = { formatOverride: source.sync.formatOverride, lastRefresh: source.sync.lastRefresh }
    }
    if (input.refreshIntervalMinutes !== undefined && (!Number.isInteger(input.refreshIntervalMinutes) || input.refreshIntervalMinutes <= 0 || input.refreshIntervalMinutes % 15 !== 0)) {
      fail('CATALOG_SOURCE_INVALID')
    }
    const material = input.url !== undefined || input.headers !== undefined
      ? await readCryptoMaterial(env.DATA)
      : null
    if (input.url !== undefined) {
      const url = validateRemoteUrl(input.url).href
      source = { ...source, encryptedUrl: await encryptText(url, material!.encryptionKey) }
    }
    if (input.headers !== undefined) {
      const safeValues = validateRemoteHeaders(input.headers)
      source = { ...source, encryptedHeaders: await encryptText(JSON.stringify(safeValues), material!.encryptionKey) }
    }
    if (input.refreshIntervalMinutes !== undefined) source = { ...source, refreshIntervalMinutes: input.refreshIntervalMinutes }
    const saved = await writeCatalogEdit(env, snapshot, { source }, now)
    let remoteUrl: string | undefined
    try {
      const encrypted = source.encryptedUrl
      if (encrypted && material) remoteUrl = await decryptText(encrypted, material.encryptionKey)
    } catch {
      remoteUrl = undefined
    }
    return { success: true, source: summarizeSource(sourceById(saved, current.id), remoteUrl) }
  }

  if (input.url !== undefined || input.headers !== undefined || input.refreshIntervalMinutes !== undefined) {
    fail('CATALOG_SOURCE_TYPE_INVALID')
  }
  if (input.content !== undefined) {
    const material = await readCryptoMaterial(env.DATA)
    const parsed = safeImportResult(input.content)
    source = {
      ...source,
      encryptedContent: await encryptText(input.content, material.encryptionKey),
      detectedFormat: parsed.format,
      warnings: parsed.warnings,
      lastAttemptAt: now,
      lastSuccessAt: now,
      lastErrorCode: undefined,
    }
    imported = parsed.nodes
  }
  const saved = imported
    ? (await commitRefresh(env, snapshot, current, source, now, undefined, imported)).saved
    : await writeCatalogEdit(env, snapshot, { source }, now)
  return { success: true, source: summarizeSource(sourceById(saved, current.id)) }
}

function parsedHeaders(value: string): Record<string, string> {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    fail('IMPORT_FAILED')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) fail('IMPORT_FAILED')
  const result: Record<string, string> = {}
  for (const [name, headerValue] of Object.entries(parsed)) {
    if (typeof headerValue !== 'string') fail('IMPORT_FAILED')
    result[name] = headerValue
  }
  return validateRemoteHeaders(result)
}

const activeSyncs = new Map<string, AbortController>()
type SyncDiff = { added: number; updated: number; missing: number; duplicates: number; skipped: number; parseFailed: number; filtered: number }
type PreparedSync = {
  d1: boolean
  revision: number
  sourceId: SourceId
  content: EncryptedValue
  diff: SyncDiff
  format: ImportFormat
  httpStatus: number
  startedAt: string
  durationMs: number
}

async function boundedSourceSync<T>(
  env: DataEnv,
  id: string,
  operation: (signal: AbortSignal, checkCancelled: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const operationId = crypto.randomUUID()
  const now = Date.now()
  const [, inserted] = await env.DB.batch([
    env.DB.prepare('DELETE FROM catalog_sync_leases WHERE expires_at <= ?').bind(now),
    env.DB.prepare(`INSERT OR IGNORE INTO catalog_sync_leases (slot, source_id, operation_id, expires_at)
      SELECT slot, ?, ?, ? FROM (SELECT 1 AS slot UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4)
      WHERE slot NOT IN (SELECT slot FROM catalog_sync_leases)
      ORDER BY slot LIMIT 1`).bind(id, operationId, now + 120_000),
  ])
  if (!inserted.meta.changes) fail('CATALOG_SYNC_BUSY')
  const controller = new AbortController()
  activeSyncs.set(id, controller)
  const checkCancelled = async () => {
    const lease = await env.DB.prepare(
      'SELECT cancelled FROM catalog_sync_leases WHERE operation_id = ? AND expires_at > ?',
    ).bind(operationId, Date.now()).first<{ cancelled: number }>()
    if (controller.signal.aborted || lease?.cancelled !== 0) throw new RemoteFetchError('REMOTE_CANCELLED')
  }
  try {
    return await operation(controller.signal, checkCancelled)
  } finally {
    if (activeSyncs.get(id) === controller) activeSyncs.delete(id)
    await env.DB.prepare('DELETE FROM catalog_sync_leases WHERE operation_id = ?').bind(operationId).run()
  }
}

export async function cancelSourceSync(env: DataEnv, id: string, previewId?: string): Promise<boolean> {
  if (previewId) {
    return boundedSourceSync(env, id, async () => {
      const pending = await env.DATA.get<PreparedSync>(previewKey(previewId), 'json')
      if (!pending || pending.sourceId !== id) return false
      await env.DATA.delete(previewKey(previewId))
      await recordRun(env, id, pending.startedAt, 'cancelled', { errorCode: 'REMOTE_CANCELLED', durationMs: pending.durationMs })
      return true
    })
  }
  const result = await env.DB.prepare('UPDATE catalog_sync_leases SET cancelled = 1 WHERE source_id = ? AND expires_at > ?')
    .bind(id, Date.now()).run()
  activeSyncs.get(id)?.abort()
  return Boolean(result.meta.changes)
}

const previewKey = (id: string) => `catalog:sync-preview:${id}`

export async function syncPreviewIdentity(env: DataEnv, previewId: string) {
  const raw = await env.DATA.get(previewKey(previewId))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { revision?: unknown; sourceId?: unknown }
    if (typeof parsed.revision !== 'number' || typeof parsed.sourceId !== 'string') return null
    return { revision: parsed.revision, sourceId: parsed.sourceId }
  } catch {
    return null
  }
}


export async function previewImportDiff(
  parsed: ImportResult,
  snapshot: CatalogSnapshot,
  sourceId?: SourceId,
  now = new Date().toISOString(),
  variants?: Map<string, RenamedParsedNode[]>,
): Promise<SyncDiff> {
  const source = sourceId ? snapshot.sources.find(candidate => candidate.id === sourceId) : undefined
  const filter = source?.inboundFilter ?? defaultInboundFilter()
  const { kept, filtered } = partitionFilteredNodes(parsed.nodes, filter)
  const cleanup = await collectFilteredNodes(filtered, filter, snapshot.nodes, sourceId)
  const renamed = kept.map(node => ({
    ...node,
    originalName: node.displayName,
    displayName: applyRenameRule(node.displayName, source?.inboundRename, { source: source?.name }),
  }))
  const groups = variants ?? await groupParsedVariants(renamed)
  const existing = new Map(snapshot.nodes.filter((node) => sourceId && node.sourceIds.includes(sourceId) && !cleanup.ids.has(node.id))
    .map((node) => [node.sourceFingerprint ?? node.fingerprint, node]))
  const diff: SyncDiff = { added: 0, updated: 0, missing: 0, duplicates: kept.length - groups.size, skipped: 0, parseFailed: 0, filtered: cleanup.names.length }
  for (const [fingerprint, imported] of groups) {
    const previous = existing.get(fingerprint)
    const raw = previous?.rawVariants.filter((variant) => variant.sourceId === sourceId)
    if (!previous) diff.added++
    else if (previous.missingSince || previous.sourceIds.length > 1 || (!previous.displayNameOverride && previous.displayName !== imported[0].displayName)
      || raw?.length !== imported.length || raw.some((variant, index) => variant.raw !== imported[index].raw || variant.format !== imported[index].format)) diff.updated++
    else diff.skipped++
  }
  diff.missing = [...existing.keys()].filter((key) => !groups.has(key)).length
  for (const warning of parsed.warnings) {
    if (/INVALID|FAILED|ERROR|MALFORMED|UNSUPPORTED_IMPORT_BLOCK/u.test(warning.code)) diff.parseFailed++
    else diff.skipped++
  }
  // Run the same reconciliation as commit to catch limits before issuing the preview.
  if (sourceId) await applyImport(snapshot, sourceId, parsed.nodes, now, groups)
  else if (snapshot.nodes.length + groups.size > MAX_NODES) fail('CATALOG_NODE_LIMIT')
  return diff
}

async function prepareSync(env: DataEnv, snapshot: CatalogSnapshot, source: Source, signal: AbortSignal, options: ImportServiceOptions) {
  const started = Date.now()
  const material = await readCryptoMaterial(env.DATA)
  const url = await decryptText(source.encryptedUrl!, material.encryptionKey)
  const headers = parsedHeaders(await decryptText(source.encryptedHeaders!, material.encryptionKey))
  const result = await fetchSourceText(snapshot, source, { url, headers }, options, signal)
  if (result.notModified) fail('IMPORT_FAILED')
  let parsed: ImportResult
  let diff: SyncDiff
  try {
    parsed = safeImportResult(result.text, source.sync?.formatOverride)
    diff = await previewImportDiff(parsed, snapshot, source.id, options.now ?? new Date(started).toISOString())
  } catch (error) {
    if (error instanceof CatalogImportError) error.httpStatus = result.status
    throw error
  }
  const prepared: PreparedSync = {
    d1: snapshotUsesD1(snapshot) === true,
    revision: snapshot.revision,
    sourceId: source.id,
    content: await encryptText(result.text, material.encryptionKey),
    diff,
    format: parsed.format,
    httpStatus: result.status,
    startedAt: options.now ?? new Date(started).toISOString(),
    durationMs: Date.now() - started,
  }
  if (signal.aborted) throw new RemoteFetchError('REMOTE_CANCELLED')
  return { prepared, parsed, url }
}

function failureMetadata(source: Source, error: unknown, now: string, started: number): NonNullable<Source['sync']> {
  return {
    ...source.sync,
    consecutiveFailures: (source.sync?.consecutiveFailures ?? 0) + 1,
    firstFailureAt: source.sync?.firstFailureAt ?? now,
    durationMs: Math.max(0, Date.now() - started),
    httpStatus: (error instanceof RemoteFetchError || error instanceof CatalogImportError) ? error.httpStatus : undefined,
  }
}

async function recordRun(
  env: DataEnv, sourceId: string, startedAt: string, status: string,
  details: { errorCode?: string; [key: string]: unknown }, options?: ImportServiceOptions,
) {
  const id = options?.refreshAttemptId ?? crypto.randomUUID()
  const finishedAt = new Date().toISOString()
  const sourceRun = env.DB.prepare(
    'INSERT INTO catalog_sync_runs (id, source_id, started_at, finished_at, status, details) VALUES (?, ?, ?, ?, ?, ?)',
  ).bind(id, sourceId, startedAt, finishedAt, status, JSON.stringify(details))
  if (options?.refreshJobId) {
    await env.DB.batch([sourceRun, env.DB.prepare(`INSERT INTO catalog_refresh_attempts
      (id, job_id, source_id, started_at, finished_at, status, retry, error_code) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, options.refreshJobId, sourceId, startedAt, finishedAt, status, Number(!!options.retry), details.errorCode ?? null)])
  } else {
    await sourceRun.run()
  }
  await env.DB.prepare(`DELETE FROM catalog_sync_runs WHERE source_id = ? AND id NOT IN
    (SELECT id FROM catalog_sync_runs WHERE source_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 20)`)
    .bind(sourceId, sourceId).run()
}

export async function previewSourceSync(env: DataEnv, sourceId: string, options: ImportServiceOptions = {}) {
  return boundedSourceSync(env, sourceId, async (signal, checkCancelled) => {
    const snapshot = await readCatalog(env)
    const source = sourceById(snapshot, sourceId)
    if (source.type !== 'remote') fail('CATALOG_SOURCE_TYPE_INVALID')
    const startedAt = options.now ?? new Date().toISOString()
    try {
      const { prepared, parsed } = await prepareSync(env, snapshot, source, signal, options)
      await checkCancelled()
      const id = crypto.randomUUID()
      await env.DATA.put(previewKey(id), JSON.stringify(prepared), { expirationTtl: 600 })
      return { id, diff: prepared.diff, format: prepared.format, warnings: parsed.warnings, durationMs: prepared.durationMs, httpStatus: prepared.httpStatus }
    } catch (error) {
      const code = signal.aborted ? 'REMOTE_CANCELLED' : catalogSyncErrorCode(error)
      const finishedAt = new Date().toISOString()
      const sync = failureMetadata(source, error, startedAt, Date.parse(startedAt))
      if (code !== 'REMOTE_CANCELLED' && (await readCatalog(env)).revision === snapshot.revision) {
        await writeCatalog(env, replaceSource(snapshot, { ...source, sync, lastAttemptAt: startedAt,
          lastErrorCode: code, updatedAt: finishedAt }), finishedAt)
      }
      await recordRun(env, sourceId, startedAt, code === 'REMOTE_CANCELLED' ? 'cancelled' : 'failed', { ...sync, lastRefresh: undefined, errorCode: code })
      throw error
    }
  })
}

// Retry only the local merge. A confirmed preview remains bound to its original revision.
async function commitRefresh(
  env: DataEnv, snapshot: CatalogSnapshot, original: Source, source: Source, now: string, checkCancelled: (() => Promise<void>) | undefined,
  nodes?: ParsedNode[], refresh?: { prepared: PreparedSync; isPreview: boolean },
) {
  for (let attempt = 0; ; attempt++) {
    const base = !checkCancelled && attempt === 0 ? snapshot : await readCatalog(env)
    if (snapshotUsesD1(snapshot) !== snapshotUsesD1(base)) fail('SOURCE_CHANGED')
    if (refresh?.isPreview && base.revision !== refresh.prepared.revision) fail('CATALOG_PREVIEW_STALE')
    if (JSON.stringify(sourceById(base, original.id)) !== JSON.stringify(original)) fail('SOURCE_CHANGED')
    const merged = replaceSource(base, source)
    const next = nodes ? await applyImport(merged, source.id, nodes, now) : merged
    if (refresh) {
      const updatedSource = sourceById(next, source.id)
      const before = new Set(base.nodes.map(node => node.id))
      const after = new Set(next.nodes.map(node => node.id))
      updatedSource.sync = {
        ...updatedSource.sync,
        lastRefresh: {
          added: next.nodes.filter(node => !before.has(node.id)).length,
          updated: refresh.prepared.diff.updated,
          removed: base.nodes.filter(node => !after.has(node.id)).length,
          filtered: updatedSource.lastFilteredCount ?? refresh.prepared.diff.filtered,
          durationMs: refresh.prepared.durationMs,
        },
      }
    }
    await checkCancelled?.()
    try {
      return { base, saved: await writeCatalog(env, next, now, base) }
    } catch (error) {
      if ((!checkCancelled && !snapshotUsesD1(base)) || !(error instanceof ApiError) || error.code !== 'CATALOG_WRITE_CONFLICT' || attempt >= 3) throw error
    }
  }
}

export async function refreshSource(
  env: DataEnv,
  sourceId: string,
  options: ImportServiceOptions = {},
): Promise<SourceOperationResult> {
  return boundedSourceSync(env, sourceId, async (signal, checkCancelled) => {
    const now = options.now ?? new Date().toISOString()
    const started = Date.now()
    const snapshot = await readCatalog(env)
    const current = sourceById(snapshot, sourceId)
    if (current.type !== 'remote') fail('CATALOG_SOURCE_TYPE_INVALID')
    if (options.requireEnabled && (!current.enabled || !current.encryptedUrl || !current.encryptedHeaders)) fail('SOURCE_CHANGED')
    let prepared: PreparedSync
    let parsed: ImportResult
    let url: string | undefined
    if (options.previewId) {
      const pending = await env.DATA.get<PreparedSync>(previewKey(options.previewId), 'json')
      if (!pending || pending.sourceId !== current.id || pending.revision !== snapshot.revision ||
        pending.d1 !== snapshotUsesD1(snapshot)) fail('CATALOG_PREVIEW_STALE')
      prepared = pending
      const material = await readCryptoMaterial(env.DATA)
      parsed = safeImportResult(await decryptText(prepared.content, material.encryptionKey), current.sync?.formatOverride)
    } else {
      try {
        ({ prepared, parsed, url } = await prepareSync(env, snapshot, current, signal, options))
      } catch (error) {
        const code = signal.aborted ? 'REMOTE_CANCELLED' : catalogSyncErrorCode(error)
        if (code === 'REMOTE_CANCELLED') {
          await recordRun(env, sourceId, now, 'cancelled', { errorCode: code }, options)
          return { success: false, source: summarizeSource(current), ...(options.refreshJobId && { errorCode: code }) }
        }
        const source: Source = {
          ...current,
          lastAttemptAt: now,
          lastErrorCode: code,
          updatedAt: now,
          sync: failureMetadata(current, error, now, started),
        }
        await commitRefresh(env, snapshot, current, source, now, checkCancelled)
        await recordRun(env, sourceId, now, 'failed', { ...source.sync, lastRefresh: undefined, errorCode: code }, options)
        await observeSourceSync(env, { source, outcome: 'failure', now }).catch(() => console.warn(JSON.stringify({ event: 'source_freshness_observe_failed' })))
        return { success: false, source: summarizeSource(source, url), ...(options.refreshJobId && { errorCode: code }) }
      }
    }
    const source: Source = {
      ...current,
      encryptedContent: prepared.content,
      detectedFormat: parsed.format,
      warnings: parsed.warnings,
      lastAttemptAt: now,
      lastSuccessAt: options.now ?? new Date().toISOString(),
      lastErrorCode: undefined,
      updatedAt: now,
      sync: {
        formatOverride: current.sync?.formatOverride,
        consecutiveFailures: 0,
        httpStatus: prepared.httpStatus,
        durationMs: prepared.durationMs,
      },
    }
    const { base, saved } = await commitRefresh(env, snapshot, current, source, now, checkCancelled,
      parsed.nodes, { prepared, isPreview: Boolean(options.previewId) })
    const previousLiveNodes = liveSourceNodeCount(base.nodes, current.id)
    if (options.previewId) await env.DATA.delete(previewKey(options.previewId))
    const savedSource = sourceById(saved, current.id)
    const { filtered, durationMs, ...changes } = savedSource.sync!.lastRefresh!
    await recordRun(env, sourceId, prepared.startedAt, 'success', {
      ...prepared.diff, ...(options.refreshJobId && changes), format: prepared.format, ...source.sync,
    }, options)
    await observeSourceSync(env, {
      source: savedSource,
      outcome: 'success',
      now,
      previousLiveNodes,
      nextLiveNodes: liveSourceNodeCount(saved.nodes, current.id),
    }).catch(() => console.warn(JSON.stringify({ event: 'source_freshness_observe_failed' })))
    return {
      success: true,
      source: summarizeSource(savedSource, url),
      changes,
      ...(options.refreshJobId ? {} : { filtered, durationMs, lastSuccessAt: savedSource.lastSuccessAt }),
    }
  })
}

export async function deleteSource(
  env: DataEnv,
  sourceId: string,
  options: ImportServiceOptions = {},
): Promise<void> {
  const now = options.now ?? new Date().toISOString()
  const snapshot = cloneSnapshot(await readCatalog(env))
  const source = sourceById(snapshot, sourceId)
  snapshot.sources = snapshot.sources.filter(({ id }) => id !== source.id)
  const deletedIds = new Set<string>()
  snapshot.nodes = snapshot.nodes.filter((node) => {
    if (!node.sourceIds.includes(source.id)) return true
    node.sourceIds = node.sourceIds.filter((id) => id !== source.id)
    node.missingSince = undefined
    node.rawVariants = node.rawVariants.filter((variant) => variant.sourceId !== source.id)
    node.updatedAt = now
    if (node.sourceIds.length > 0 || node.retained) return true
    deletedIds.add(node.id)
    return false
  })
  await writeCatalog(env, snapshot, now)
}
