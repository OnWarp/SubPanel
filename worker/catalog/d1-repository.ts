import { decodeSettingJson } from '../db/settings-repository.js'
import { env as workerEnv } from 'cloudflare:workers'
import { decryptText, encryptedValueSchema, encryptText, readCryptoMaterial } from '../platform/crypto.js'
import { batch, type AppDatabase } from '../db/db.js'
import {
  CATALOG_D1_READY_KEY,
  CATALOG_SETTING_KEYS,
  countRows,
  deleteSettings,
  readSettingMap,
  upsertSettingStatement,
} from '../db/module-switch.js'
import {
  convertCatalogRows,
  type NodeRawVariantRow,
  type NodeRow,
  type SourceRow,
} from '../migration/catalog.js'
import {
  emptyCatalogSnapshot,
  upgradeCatalogSnapshot,
  type CatalogSnapshot,
} from './schema.js'

export type CatalogCounts = {
  sources: number
  nodes: number
  nodeRawVariants: number
}

type CatalogMeta = {
  schemaVersion: 2
  revision: number
  updatedAt: string
  nextSourceId: number
  nextNodeId: number
  sourceOrder: string[]
  nodeOrder: string[]
}

type SourceSql = {
  id: string
  name: string
  type: 'manual' | 'file' | 'remote'
  enabled: number
  sync_metadata: string | null
  keep_on_failure?: number
  encrypted_content: string | null
  encrypted_url: string | null
  encrypted_headers: string | null
  refresh_interval_minutes: number | null
  detected_format: string | null
  warnings: string
  last_attempt_at: string | null
  last_success_at: string | null
  last_error_code: string | null
  egress: string | null
  inbound_filter?: string | null
  inbound_rename?: string | null
  last_filtered_count?: number | null
  last_filtered_names?: string | null
  created_at: string
  updated_at: string
}

type NodeSql = {
  id: string
  protocol: string
  display_name: string
  server: string
  port: number
  credentials: string
  tls: string | null
  transport: string | null
  plugin: string | null
  extensions: string
  source_metadata: string | null
  fingerprint: string
  source_ids: string
  enabled: number
  retained: number
  sort_order: number
  region_label?: string | null
  region_label_manual?: number | null
  original_name?: string | null
  created_at: string
  updated_at: string
}

type VariantSql = {
  id: number
  node_id: string
  source_id: string
  format: string
  raw: string
  extensions: string
}

const CATALOG_META_KEYS = [
  CATALOG_SETTING_KEYS.schemaVersion,
  CATALOG_SETTING_KEYS.revision,
  CATALOG_SETTING_KEYS.updatedAt,
  CATALOG_SETTING_KEYS.nextSourceId,
  CATALOG_SETTING_KEYS.nextNodeId,
  CATALOG_SETTING_KEYS.entityOrder,
] as const

function corrupt(): never {
  throw new Error('Catalog snapshot is corrupt')
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    corrupt()
  }
}

function optionalJson(raw: string | null): unknown {
  if (raw === null) return undefined
  return parseJson(raw)
}

function assignOptional(target: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined && value !== null) target[key] = value
}

function orderExactly<T extends { id: string }>(rows: T[], order: string[]): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  if (order.length !== rows.length || order.some((id) => !byId.has(id))) corrupt()
  return order.map((id) => byId.get(id)!)
}

// External maintenance scripts have written catalog meta values with an extra
// JSON encoding layer (a JSON string containing JSON). Unwrap that layer for
// the scalar meta keys instead of failing the whole catalog read; genuinely
// invalid values still fall through to the corrupt checks below.
function unwrapMetaValue(value: unknown): unknown {
  let current = value
  for (let depth = 0; depth < 3 && typeof current === 'string'; depth += 1) {
    try {
      const parsed: unknown = JSON.parse(current)
      if (typeof parsed !== 'string' && typeof parsed !== 'number'
        && (parsed === null || typeof parsed !== 'object')) return current
      current = parsed
    } catch {
      return current
    }
  }
  return current
}

function metaNumber(value: unknown): unknown {
  const unwrapped = unwrapMetaValue(value)
  return typeof unwrapped === 'string' && /^\d+$/u.test(unwrapped) ? Number(unwrapped) : unwrapped
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) corrupt()
  return value
}

function metaFromSnapshot(snapshot: CatalogSnapshot): CatalogMeta {
  return {
    schemaVersion: 2,
    revision: snapshot.revision,
    updatedAt: snapshot.updatedAt,
    nextSourceId: snapshot.nextSourceId,
    nextNodeId: snapshot.nextNodeId,
    sourceOrder: snapshot.sources.map((source) => source.id),
    nodeOrder: snapshot.nodes.map((node) => node.id),
  }
}

function deleteMissing(db: AppDatabase, table: 'sources' | 'nodes', ids: string[]): D1PreparedStatement {
  return db.prepare(`DELETE FROM ${table} WHERE id NOT IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids))
}

export async function clearCatalogStorage(db: AppDatabase): Promise<void> {
  const hasPlanNodeMembers = await db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plan_node_members'",
  ).first()
  await batch(db, [
    db.prepare('DELETE FROM node_raw_variants'),
    db.prepare('DELETE FROM subscription_nodes'),
    ...(hasPlanNodeMembers ? [
      db.prepare('DELETE FROM plan_node_members'),
      db.prepare('DELETE FROM plan_source_rules'),
    ] : []),
    db.prepare('DELETE FROM nodes'),
    db.prepare('DELETE FROM sources'),
  ])
  await deleteSettings(db, CATALOG_META_KEYS)
}

export async function catalogCounts(db: AppDatabase): Promise<CatalogCounts> {
  const [sources, nodes, nodeRawVariants] = await Promise.all([
    countRows(db, 'sources'),
    countRows(db, 'nodes'),
    countRows(db, 'node_raw_variants'),
  ])
  return { sources, nodes, nodeRawVariants }
}

const CATALOG_ENCRYPTION_KEY = 'catalog_encrypted_storage'
const ENCRYPTED_VARIANT_PREFIX = 'subpanel:encrypted:v1:'

async function readNodePayload(row: NodeSql, key: () => Promise<string>) {
  const stored = parseJson(row.credentials)
  const encrypted = stored && typeof stored === 'object' && 'subpanelEncrypted' in stored
  const envelope = encryptedValueSchema.safeParse(encrypted ? stored.subpanelEncrypted : undefined)
  if (envelope.success) {
    return JSON.parse(await decryptText(envelope.data, await key())) as {
      credentials: unknown; tls: unknown; transport: unknown; plugin: unknown; extensions: unknown
    }
  }
  return {
    credentials: stored, extensions: parseJson(row.extensions), tls: optionalJson(row.tls),
    transport: optionalJson(row.transport), plugin: optionalJson(row.plugin),
  }
}

async function readVariantPayload(row: VariantSql, key: () => Promise<string>) {
  if (row.raw.startsWith(ENCRYPTED_VARIANT_PREFIX)) {
    const envelope = encryptedValueSchema.parse(JSON.parse(row.raw.slice(ENCRYPTED_VARIANT_PREFIX.length)))
    return JSON.parse(await decryptText(envelope, await key())) as { raw: string; extensions: unknown }
  }
  return { raw: row.raw, extensions: parseJson(row.extensions) }
}

export async function readCatalogFromD1(db: AppDatabase): Promise<CatalogSnapshot> {
  try {
    // Keep the revision and the rows it guards in the same read transaction.
    const [sources, nodes, variants, meta] = await db.batch([
      db.prepare('SELECT * FROM sources'),
      db.prepare('SELECT * FROM nodes'),
      db.prepare('SELECT * FROM node_raw_variants ORDER BY id'),
      db.prepare(`SELECT key, value FROM system_settings WHERE key IN (${CATALOG_META_KEYS.map(() => '?').join(',')})`)
        .bind(...CATALOG_META_KEYS),
    ])
    const metaRows = meta.results as { key: string, value: string }[]
    const settings = new Map(metaRows.map(row => [row.key, decodeSettingJson(row.value)]))
    const sourceRows = sources.results as SourceSql[]
    const nodeRows = nodes.results as NodeSql[]
    const hasRows = sourceRows.length + nodeRows.length > 0
    const revision = metaNumber(settings.get(CATALOG_SETTING_KEYS.revision))
    if (revision === undefined && !hasRows) return emptyCatalogSnapshot()

    const updatedAt = unwrapMetaValue(settings.get(CATALOG_SETTING_KEYS.updatedAt))
    const nextSourceId = metaNumber(settings.get(CATALOG_SETTING_KEYS.nextSourceId))
    const nextNodeId = metaNumber(settings.get(CATALOG_SETTING_KEYS.nextNodeId))
    const storedOrder = unwrapMetaValue(settings.get(CATALOG_SETTING_KEYS.entityOrder))
    if (
      typeof revision !== 'number' ||
      typeof updatedAt !== 'string' ||
      typeof nextSourceId !== 'number' ||
      typeof nextNodeId !== 'number' ||
      storedOrder === null ||
      typeof storedOrder !== 'object' ||
      Array.isArray(storedOrder)
    ) corrupt()

    const order = storedOrder as { sources?: unknown, nodes?: unknown }
    const orderedSources = orderExactly(sourceRows, asStringArray(order.sources))
    const orderedNodes = orderExactly(nodeRows, asStringArray(order.nodes))

    const variantsByNode = new Map<string, VariantSql[]>()
    for (const variant of variants.results as VariantSql[]) {
      const list = variantsByNode.get(variant.node_id) ?? []
      list.push(variant)
      variantsByNode.set(variant.node_id, list)
    }

    let keyPromise: Promise<string> | undefined
    const key = () => keyPromise ??= readCryptoMaterial(workerEnv.DATA).then(material => material.encryptionKey)
    const snapshot = {
      schemaVersion: 2,
      revision,
      updatedAt,
      nextSourceId,
      nextNodeId,
      sources: orderedSources.map((row) => {
        const source: Record<string, unknown> = {
          id: row.id,
          name: row.name,
          type: row.type,
          enabled: row.enabled === 1,
          keepOnFailure: row.keep_on_failure !== 0,
          warnings: parseJson(row.warnings),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }
        assignOptional(source, 'encryptedContent', optionalJson(row.encrypted_content))
        assignOptional(source, 'encryptedUrl', optionalJson(row.encrypted_url))
        assignOptional(source, 'encryptedHeaders', optionalJson(row.encrypted_headers))
        assignOptional(source, 'refreshIntervalMinutes', row.refresh_interval_minutes)
        assignOptional(source, 'sync', optionalJson(row.sync_metadata ?? null))
        assignOptional(source, 'detectedFormat', row.detected_format)
        assignOptional(source, 'lastAttemptAt', row.last_attempt_at)
        assignOptional(source, 'lastSuccessAt', row.last_success_at)
        assignOptional(source, 'lastErrorCode', row.last_error_code)
        assignOptional(source, 'egress', optionalJson(row.egress ?? null))
        assignOptional(source, 'inboundFilter', optionalJson(row.inbound_filter ?? null))
        assignOptional(source, 'inboundRename', optionalJson(row.inbound_rename ?? null))
        assignOptional(source, 'lastFilteredCount', row.last_filtered_count ?? null)
        assignOptional(source, 'lastFilteredNames', optionalJson(row.last_filtered_names ?? null))
        return source
      }),
      nodes: await Promise.all(orderedNodes.map(async (row) => {
        const payload = await readNodePayload(row, key)
        const node: Record<string, unknown> = {
          ...JSON.parse(row.source_metadata ?? '{}'),
          id: row.id,
          protocol: row.protocol,
          displayName: row.display_name,
          server: row.server,
          port: row.port,
          credentials: payload.credentials,
          extensions: payload.extensions,
          fingerprint: row.fingerprint,
          sourceIds: parseJson(row.source_ids),
          rawVariants: await Promise.all((variantsByNode.get(row.id) ?? []).map(async (variant) => ({
            sourceId: variant.source_id,
            format: variant.format,
            ...await readVariantPayload(variant, key),
          }))),
          enabled: row.enabled === 1,
          retained: row.retained === 1,
          order: row.sort_order,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        }
        assignOptional(node, 'originalName', row.original_name ?? null)
        assignOptional(node, 'regionLabel', row.region_label ?? null)
        if (row.region_label_manual === 1) node.regionLabelManual = true
        assignOptional(node, 'tls', payload.tls)
        assignOptional(node, 'transport', payload.transport)
        assignOptional(node, 'plugin', payload.plugin)
        return node
      })),
    }
    return upgradeCatalogSnapshot(snapshot)
  } catch (error) {
    if (error instanceof Error && error.message === 'Catalog snapshot is corrupt') throw error
    throw new Error('Catalog snapshot is corrupt')
  }
}

function sourceInsert(db: AppDatabase, row: SourceRow, sync: string | null): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO sources (
      id, name, type, enabled, keep_on_failure,
      encrypted_content, encrypted_url, encrypted_headers,
      refresh_interval_minutes, detected_format, warnings,
      last_attempt_at, last_success_at, last_error_code, egress,
      inbound_filter, inbound_rename, last_filtered_count, last_filtered_names,
      created_at, updated_at, sync_metadata
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      type = excluded.type,
      enabled = excluded.enabled,
      keep_on_failure = excluded.keep_on_failure,
      encrypted_content = excluded.encrypted_content,
      encrypted_url = excluded.encrypted_url,
      encrypted_headers = excluded.encrypted_headers,
      refresh_interval_minutes = excluded.refresh_interval_minutes,
      detected_format = excluded.detected_format,
      warnings = excluded.warnings,
      last_attempt_at = excluded.last_attempt_at,
      last_success_at = excluded.last_success_at,
      last_error_code = excluded.last_error_code,
      egress = excluded.egress,
      inbound_filter = excluded.inbound_filter,
      inbound_rename = excluded.inbound_rename,
      last_filtered_count = excluded.last_filtered_count,
      last_filtered_names = excluded.last_filtered_names,
      created_at = excluded.created_at,
      sync_metadata = excluded.sync_metadata,
      updated_at = excluded.updated_at`,
  ).bind(
    row.id,
    row.name,
    row.type,
    row.enabled,
    row.keep_on_failure,
    row.encrypted_content,
    row.encrypted_url,
    row.encrypted_headers,
    row.refresh_interval_minutes,
    row.detected_format,
    row.warnings,
    row.last_attempt_at,
    row.last_success_at,
    row.last_error_code,
    row.egress,
    row.inbound_filter,
    row.inbound_rename,
    row.last_filtered_count,
    row.last_filtered_names,
    row.created_at,
    row.updated_at,
    sync,
  )
}

function nodeInsert(db: AppDatabase, row: NodeRow, metadata: string): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO nodes (
      id, protocol, display_name, server, port,
      credentials, tls, transport, plugin, extensions,
      fingerprint, source_ids, enabled, retained, sort_order,
      region_label, region_label_manual, original_name,
      created_at, updated_at, source_metadata
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      protocol = excluded.protocol,
      display_name = excluded.display_name,
      server = excluded.server,
      port = excluded.port,
      credentials = excluded.credentials,
      tls = excluded.tls,
      transport = excluded.transport,
      plugin = excluded.plugin,
      extensions = excluded.extensions,
      fingerprint = excluded.fingerprint,
      source_ids = excluded.source_ids,
      enabled = excluded.enabled,
      retained = excluded.retained,
      sort_order = excluded.sort_order,
      region_label = excluded.region_label,
      region_label_manual = excluded.region_label_manual,
      original_name = excluded.original_name,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at,
      source_metadata = excluded.source_metadata`,
  ).bind(
    row.id,
    row.protocol,
    row.display_name,
    row.server,
    row.port,
    row.credentials,
    row.tls,
    row.transport,
    row.plugin,
    row.extensions,
    row.fingerprint,
    row.source_ids,
    row.enabled,
    row.retained,
    row.sort_order,
    row.region_label,
    row.region_label_manual,
    row.original_name,
    row.created_at,
    row.updated_at,
    metadata,
  )
}

function variantInsert(db: AppDatabase, row: NodeRawVariantRow): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO node_raw_variants (node_id, source_id, format, raw, extensions)
     VALUES (?, ?, ?, ?, ?)`,
  ).bind(row.node_id, row.source_id, row.format, row.raw, row.extensions)
}

export async function persistCatalogSnapshot(db: AppDatabase, snapshot: CatalogSnapshot, current?: CatalogSnapshot, audit?: D1PreparedStatement): Promise<void> {
  const alreadyEncrypted = await readSettingMap(db, [CATALOG_ENCRYPTION_KEY])
  const encrypt = workerEnv.CATALOG_ENCRYPT_AT_REST === 'true' || alreadyEncrypted.get(CATALOG_ENCRYPTION_KEY) === true
  const expectedRevision = current?.revision
  // The first encrypted write upgrades existing plaintext in the same transaction.
  const upgrade = encrypt && alreadyEncrypted.get(CATALOG_ENCRYPTION_KEY) !== true
  const oldNodes = new Map(current?.nodes.map(node => [node.id, node]))
  const oldSources = new Map(current?.sources.map(source => [source.id, source]))
  const changedNodes = new Set(snapshot.nodes.filter(node =>
    upgrade || JSON.stringify(oldNodes.get(node.id)) !== JSON.stringify(node)).map(node => node.id))
  const changedSources = new Set(snapshot.sources.filter(source =>
    JSON.stringify(oldSources.get(source.id)) !== JSON.stringify(source)).map(source => source.id))
  const variantIds = new Set<string>()
  const detached: D1PreparedStatement[] = []
  for (const node of snapshot.nodes) {
    if (!changedNodes.has(node.id)) continue
    const before = oldNodes.get(node.id)
    if (!upgrade && before) {
      // Splitting a shared node must preserve the other sources' ciphertext and order.
      const kept = before.rawVariants.filter(variant => node.sourceIds.includes(variant.sourceId))
      if (JSON.stringify(kept) === JSON.stringify(node.rawVariants)) {
        if (kept.length !== before.rawVariants.length) {
          detached.push(db.prepare(`DELETE FROM node_raw_variants
            WHERE node_id = ? AND source_id NOT IN (SELECT value FROM json_each(?))`)
            .bind(node.id, JSON.stringify(node.sourceIds)))
        }
        continue
      }
    }
    variantIds.add(node.id)
  }
  const { rows } = convertCatalogRows(snapshot, { nodes: changedNodes, sources: changedSources, variants: variantIds })
  let nodes = rows.nodes
  let variants = rows.node_raw_variants
  if (encrypt) {
    const { encryptionKey } = await readCryptoMaterial(workerEnv.DATA)
    nodes = await Promise.all(nodes.map(async row => ({
      ...row,
      credentials: JSON.stringify({ subpanelEncrypted: await encryptText(JSON.stringify({
        credentials: parseJson(row.credentials), extensions: parseJson(row.extensions),
        tls: optionalJson(row.tls), transport: optionalJson(row.transport), plugin: optionalJson(row.plugin),
      }), encryptionKey) }),
      tls: null, transport: null, plugin: null, extensions: '{}',
    })))
    variants = await Promise.all(variants.map(async row => ({
      ...row,
      raw: ENCRYPTED_VARIANT_PREFIX + JSON.stringify(await encryptText(JSON.stringify({
        raw: row.raw, extensions: parseJson(row.extensions),
      }), encryptionKey)),
      extensions: '{}',
    })))
  }
  const meta = metaFromSnapshot(snapshot)
  const hasPlanDefinitions = await db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plan_definitions'",
  ).first()
  const hasPlanNodeMembers = await db.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='plan_node_members'",
  ).first()
  const planImportGuard = hasPlanDefinitions
    ? "OR EXISTS (SELECT 1 FROM plan_definitions WHERE archived_at IS NULL)"
    : ''
  const nodeById = new Map(snapshot.nodes.map(node => [node.id, node]))
  const sourceById = new Map(snapshot.sources.map(source => [source.id, source]))
  const removedIds = current?.nodes.filter(node => !nodeById.has(node.id)).map(node => node.id) ?? []
  const removed = JSON.stringify(removedIds)
  const removedSources = current?.sources.filter(source => !sourceById.has(source.id)) ?? []
  const previous = current && metaFromSnapshot(current)
  const orderChanged = !previous?.revision || JSON.stringify(previous.nodeOrder) !== JSON.stringify(meta.nodeOrder)
    || JSON.stringify(previous.sourceOrder) !== JSON.stringify(meta.sourceOrder)
  const statements: D1PreparedStatement[] = [
    // A stale revision or a legacy import over P2 assignments aborts the whole batch.
    ...(expectedRevision === undefined ? [db.prepare(`INSERT INTO system_settings (key, value, updated_at)
      SELECT 'catalog_import_conflict', NULL, ? WHERE EXISTS (SELECT 1 FROM subscription_nodes)
        ${planImportGuard}`).bind(meta.updatedAt)] : [db.prepare(`INSERT INTO system_settings (key, value, updated_at)
      SELECT 'catalog_write_conflict', NULL, ?
      WHERE COALESCE((SELECT json_extract(value, '$') FROM system_settings WHERE key = ?), 0) != ?
        OR NOT EXISTS (SELECT 1 FROM system_settings WHERE key=? AND value='true')`)
      .bind(meta.updatedAt, CATALOG_SETTING_KEYS.revision, expectedRevision, CATALOG_D1_READY_KEY)]),
    ...(audit ? [audit] : []),
    ...(encrypt ? [upsertSettingStatement(db, CATALOG_ENCRYPTION_KEY, true, meta.updatedAt)] : [
      db.prepare(`INSERT INTO system_settings (key, value, updated_at)
        SELECT 'catalog_write_conflict', NULL, ? WHERE EXISTS (SELECT 1 FROM system_settings WHERE key=? AND value='true')`)
        .bind(meta.updatedAt, CATALOG_ENCRYPTION_KEY),
    ]),
    ...(current ? [
      ...(!removedIds.length ? [] : [
        db.prepare('DELETE FROM subscription_nodes WHERE node_id IN (SELECT value FROM json_each(?))').bind(removed),
        ...(hasPlanNodeMembers ? [
          db.prepare('DELETE FROM plan_node_members WHERE node_id IN (SELECT value FROM json_each(?))').bind(removed),
        ] : []),
        db.prepare('DELETE FROM nodes WHERE id IN (SELECT value FROM json_each(?))').bind(removed),
      ]),
      ...removedSources.map(source => db.prepare('DELETE FROM sources WHERE id = ?').bind(source.id)),
    ] : [
      // Legacy KV import has no D1 baseline. Its assignment guard runs above.
      deleteMissing(db, 'nodes', meta.nodeOrder),
      deleteMissing(db, 'sources', meta.sourceOrder),
    ]),
    ...detached,
    ...(variantIds.size ? [
      db.prepare('DELETE FROM node_raw_variants WHERE node_id IN (SELECT value FROM json_each(?))')
        .bind(JSON.stringify([...variantIds])),
    ] : []),
    ...rows.sources.map(row => sourceInsert(db, row, JSON.stringify(sourceById.get(row.id)?.sync) ?? null)),
    ...nodes.map(row => {
      const { sourceFingerprint, originNodeId, displayNameOverride, tags, region, lastSeenAt, missingSince } = nodeById.get(row.id)!
      return nodeInsert(db, row, JSON.stringify({
        sourceFingerprint, originNodeId, displayNameOverride, tags, region, lastSeenAt, missingSince,
      }))
    }),
    ...(hasPlanNodeMembers && nodes.length ? [
      autoIncludeMembers(db, meta.updatedAt, null, [...changedNodes]),
    ] : []),
    ...variants.map((row) => variantInsert(db, row)),
    ...(!previous || previous.revision === 0 ? [upsertSettingStatement(db, CATALOG_SETTING_KEYS.schemaVersion, meta.schemaVersion, meta.updatedAt)] : []),
    upsertSettingStatement(db, CATALOG_SETTING_KEYS.revision, meta.revision, meta.updatedAt),
    upsertSettingStatement(db, CATALOG_SETTING_KEYS.updatedAt, meta.updatedAt, meta.updatedAt),
    ...(!previous?.revision || previous.nextSourceId !== meta.nextSourceId ? [upsertSettingStatement(db, CATALOG_SETTING_KEYS.nextSourceId, meta.nextSourceId, meta.updatedAt)] : []),
    ...(!previous?.revision || previous.nextNodeId !== meta.nextNodeId ? [upsertSettingStatement(db, CATALOG_SETTING_KEYS.nextNodeId, meta.nextNodeId, meta.updatedAt)] : []),
    ...(orderChanged ? [upsertSettingStatement(db, CATALOG_SETTING_KEYS.entityOrder, {
      sources: meta.sourceOrder,
      nodes: meta.nodeOrder,
    }, meta.updatedAt)] : []),
  ]
  await batch(db, statements)
}

export function autoIncludeMembers(db: AppDatabase, now: string, planId: string | null = null, nodeIds?: string[]) {
  return db.prepare(`INSERT OR IGNORE INTO plan_node_members
    (plan_id, node_id, relation, position, origin, created_at, updated_at)
    SELECT r.plan_id, n.id, 'included', 0, 'auto', ?, ?
    FROM plan_source_rules r
    JOIN nodes n ON n.enabled = 1
      ${nodeIds ? 'AND n.id IN (SELECT value FROM json_each(?))' : ''}
      AND EXISTS (SELECT 1 FROM json_each(n.source_ids) WHERE value = r.source_id)
    WHERE r.auto_include = 1 AND (? IS NULL OR r.plan_id = ?)
      AND (r.regions IS NULL OR n.region_label IN (SELECT value FROM json_each(r.regions)))
      AND NOT EXISTS (SELECT 1 FROM plan_node_members m
        WHERE m.plan_id = r.plan_id AND m.node_id = n.id)`).bind(now, now, ...(nodeIds ? [JSON.stringify(nodeIds)] : []), planId, planId)
}
