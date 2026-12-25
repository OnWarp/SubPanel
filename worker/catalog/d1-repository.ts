import { env as workerEnv } from 'cloudflare:workers'
import { decryptText, encryptedValueSchema, encryptText, readCryptoMaterial } from '../platform/crypto.js'
import { batch, type AppDatabase } from '../db/db.js'
import {
  CATALOG_SETTING_KEYS,
  countRows,
  deleteSettings,
  readSettingMap,
  upsertSettingStatement,
} from '../db/module-switch.js'
import {
  convertCatalog,
  type GroupNodeOrderRow,
  type GroupNodeRow,
  type GroupRow,
  type GroupSourceRow,
  type NodeRawVariantRow,
  type NodeRow,
  type SourceRow,
} from '../migration/catalog.js'
import {
  emptyCatalogSnapshot,
  storedGroupRulesSchema,
  nodeSchema,
  upgradeCatalogSnapshot,
  type CatalogSnapshot,
} from './schema.js'

const groupCandidateSchema = nodeSchema.pick({
  id: true, protocol: true, displayName: true, sourceIds: true, retained: true, tags: true, region: true,
})

type GroupCandidateSql = Pick<NodeSql, 'id' | 'protocol' | 'display_name' | 'source_ids' | 'retained'> & {
  tags: string | null
  region: string | null
}

type GroupMembershipSql = Pick<GroupSql, 'id' | 'match_rules'> & {
  source_ids: string
  included_ids: string
  excluded_ids: string
}

export type CatalogCounts = {
  sources: number
  nodes: number
  nodeRawVariants: number
  groups: number
  groupSources: number
  groupNodes: number
  groupNodeOrder: number
}

type CatalogMeta = {
  schemaVersion: 2
  revision: number
  updatedAt: string
  nextSourceId: number
  nextNodeId: number
  nextGroupId: number
  sourceOrder: string[]
  nodeOrder: string[]
  groupOrder: string[]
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

type GroupSql = {
  match_rules: string | null
  id: string
  name: string
  created_at: string
  updated_at: string
}

type GroupSourceSql = { group_id: string, source_id: string, position: number }
type GroupNodeSql = { group_id: string, node_id: string, relation: 'included' | 'excluded', position: number }
type GroupOrderSql = { group_id: string, node_id: string, position: number }

const CATALOG_META_KEYS = [
  CATALOG_SETTING_KEYS.schemaVersion,
  CATALOG_SETTING_KEYS.revision,
  CATALOG_SETTING_KEYS.updatedAt,
  CATALOG_SETTING_KEYS.nextSourceId,
  CATALOG_SETTING_KEYS.nextNodeId,
  CATALOG_SETTING_KEYS.nextGroupId,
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

function idsByPosition(rows: { position: number, id: string }[]): string[] {
  return [...rows].sort((left, right) => left.position - right.position).map((row) => row.id)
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
    nextGroupId: snapshot.nextGroupId,
    sourceOrder: snapshot.sources.map((source) => source.id),
    nodeOrder: snapshot.nodes.map((node) => node.id),
    groupOrder: snapshot.groups.map((group) => group.id),
  }
}

function deleteMissing(db: AppDatabase, table: 'sources' | 'groups', ids: string[]): D1PreparedStatement {
  return db.prepare(`DELETE FROM ${table} WHERE id NOT IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids))
}

export async function clearCatalogStorage(db: AppDatabase): Promise<void> {
  await batch(db, [
    db.prepare('DELETE FROM group_node_order'),
    db.prepare('DELETE FROM group_nodes'),
    db.prepare('DELETE FROM group_sources'),
    db.prepare('DELETE FROM node_raw_variants'),
    db.prepare('DELETE FROM groups'),
    db.prepare('DELETE FROM subscription_nodes'),
    db.prepare('DELETE FROM nodes'),
    db.prepare('DELETE FROM sources'),
  ])
  await deleteSettings(db, CATALOG_META_KEYS)
}

export async function catalogCounts(db: AppDatabase): Promise<CatalogCounts> {
  const [sources, nodes, nodeRawVariants, groups, groupSources, groupNodes, groupNodeOrder] = await Promise.all([
    countRows(db, 'sources'),
    countRows(db, 'nodes'),
    countRows(db, 'node_raw_variants'),
    countRows(db, 'groups'),
    countRows(db, 'group_sources'),
    countRows(db, 'group_nodes'),
    countRows(db, 'group_node_order'),
  ])
  return { sources, nodes, nodeRawVariants, groups, groupSources, groupNodes, groupNodeOrder }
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

export async function readGroupMembership(db: AppDatabase, groupIds: string[]) {
  // Selection needs neither rendering data nor node order. Read the matching
  // fields and relations together so they come from one catalog state.
  const [nodes, sources, groups] = await db.batch([
    db.prepare(`SELECT id, protocol, display_name, source_ids, retained,
      source_metadata -> '$.tags' AS tags, source_metadata -> '$.region' AS region
      FROM nodes WHERE enabled=1`),
    db.prepare('SELECT id FROM sources WHERE enabled=1'),
    db.prepare(`SELECT g.id, g.match_rules,
      (SELECT json_group_array(source_id) FROM group_sources WHERE group_id=g.id) AS source_ids,
      (SELECT json_group_array(node_id) FROM group_nodes WHERE group_id=g.id AND relation='included') AS included_ids,
      (SELECT json_group_array(node_id) FROM group_nodes WHERE group_id=g.id AND relation='excluded') AS excluded_ids
      FROM groups g WHERE g.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(groupIds)),
  ])
  return {
    nodes: (nodes.results as GroupCandidateSql[]).map(row => groupCandidateSchema.parse({
      id: row.id, protocol: row.protocol, displayName: row.display_name, sourceIds: parseJson(row.source_ids),
      retained: row.retained === 1, tags: optionalJson(row.tags), region: optionalJson(row.region),
    })),
    sources: (sources.results as { id: string }[]).map(({ id }) => ({ id, enabled: true })),
    groups: (groups.results as GroupMembershipSql[]).map(row => ({
      id: row.id,
      rules: row.match_rules === null ? undefined : storedGroupRulesSchema.parse(parseJson(row.match_rules)),
      sourceIds: asStringArray(parseJson(row.source_ids)),
      includedNodeIds: asStringArray(parseJson(row.included_ids)),
      excludedNodeIds: asStringArray(parseJson(row.excluded_ids)),
    })),
  }
}

export async function readCatalogFromD1(db: AppDatabase): Promise<CatalogSnapshot> {
  try {
    const [sources, nodes, variants, groups, groupSources, groupNodes, groupOrder, settings] = await Promise.all([
      db.prepare('SELECT * FROM sources').all<SourceSql>(),
      db.prepare('SELECT * FROM nodes').all<NodeSql>(),
      db.prepare('SELECT * FROM node_raw_variants ORDER BY id').all<VariantSql>(),
      db.prepare('SELECT * FROM groups').all<GroupSql>(),
      db.prepare('SELECT group_id, source_id, position FROM group_sources ORDER BY group_id, position').all<GroupSourceSql>(),
      db.prepare('SELECT group_id, node_id, relation, position FROM group_nodes ORDER BY group_id, relation, position').all<GroupNodeSql>(),
      db.prepare('SELECT group_id, node_id, position FROM group_node_order ORDER BY group_id, position').all<GroupOrderSql>(),
      readSettingMap(db, CATALOG_META_KEYS),
    ])

    const sourceRows = sources.results
    const nodeRows = nodes.results
    const groupRows = groups.results
    const hasRows = sourceRows.length + nodeRows.length + groupRows.length > 0
    const revision = settings.get(CATALOG_SETTING_KEYS.revision)
    if (revision === undefined && !hasRows) return emptyCatalogSnapshot()

    const updatedAt = settings.get(CATALOG_SETTING_KEYS.updatedAt)
    const nextSourceId = settings.get(CATALOG_SETTING_KEYS.nextSourceId)
    const nextNodeId = settings.get(CATALOG_SETTING_KEYS.nextNodeId)
    const nextGroupId = settings.get(CATALOG_SETTING_KEYS.nextGroupId)
    const storedOrder = settings.get(CATALOG_SETTING_KEYS.entityOrder)
    if (
      typeof revision !== 'number' ||
      typeof updatedAt !== 'string' ||
      typeof nextSourceId !== 'number' ||
      typeof nextNodeId !== 'number' ||
      typeof nextGroupId !== 'number' ||
      storedOrder === null ||
      typeof storedOrder !== 'object' ||
      Array.isArray(storedOrder)
    ) corrupt()

    const order = storedOrder as { sources?: unknown, nodes?: unknown, groups?: unknown }
    const orderedSources = orderExactly(sourceRows, asStringArray(order.sources))
    const orderedNodes = orderExactly(nodeRows, asStringArray(order.nodes))
    const orderedGroups = orderExactly(groupRows, asStringArray(order.groups))

    const variantsByNode = new Map<string, VariantSql[]>()
    for (const variant of variants.results) {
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
      nextGroupId,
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
      groups: orderedGroups.map((row) => ({
        id: row.id,
        name: row.name,
        rules: optionalJson(row.match_rules ?? null),
        sourceIds: idsByPosition(groupSources.results.filter((item) => item.group_id === row.id).map((item) => ({ position: item.position, id: item.source_id }))),
        includedNodeIds: idsByPosition(groupNodes.results.filter((item) => item.group_id === row.id && item.relation === 'included').map((item) => ({ position: item.position, id: item.node_id }))),
        excludedNodeIds: idsByPosition(groupNodes.results.filter((item) => item.group_id === row.id && item.relation === 'excluded').map((item) => ({ position: item.position, id: item.node_id }))),
        nodeOrder: idsByPosition(groupOrder.results.filter((item) => item.group_id === row.id).map((item) => ({ position: item.position, id: item.node_id }))),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    }
    return upgradeCatalogSnapshot(snapshot)
  } catch (error) {
    if (error instanceof Error && error.message === 'Catalog snapshot is corrupt') throw error
    throw new Error('Catalog snapshot is corrupt')
  }
}

function sourceInsert(db: AppDatabase, row: SourceRow): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO sources (
      id, name, type, enabled, keep_on_failure,
      encrypted_content, encrypted_url, encrypted_headers,
      refresh_interval_minutes, detected_format, warnings,
      last_attempt_at, last_success_at, last_error_code, egress,
      inbound_filter, inbound_rename, last_filtered_count, last_filtered_names,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
  )
}

function nodeInsert(db: AppDatabase, row: NodeRow): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO nodes (
      id, protocol, display_name, server, port,
      credentials, tls, transport, plugin, extensions,
      fingerprint, source_ids, enabled, retained, sort_order,
      region_label, region_label_manual, original_name,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
  )
}

function variantInsert(db: AppDatabase, row: NodeRawVariantRow): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO node_raw_variants (node_id, source_id, format, raw, extensions)
     VALUES (?, ?, ?, ?, ?)`,
  ).bind(row.node_id, row.source_id, row.format, row.raw, row.extensions)
}

function groupInsert(db: AppDatabase, row: GroupRow): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO groups (id, name, created_at, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at`,
  ).bind(row.id, row.name, row.created_at, row.updated_at)
}

function groupSourceInsert(db: AppDatabase, row: GroupSourceRow): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO group_sources (group_id, source_id, position) VALUES (?, ?, ?)`,
  ).bind(row.group_id, row.source_id, row.position)
}

function groupNodeInsert(db: AppDatabase, row: GroupNodeRow): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO group_nodes (group_id, node_id, relation, position) VALUES (?, ?, ?, ?)`,
  ).bind(row.group_id, row.node_id, row.relation, row.position)
}

function groupOrderInsert(db: AppDatabase, row: GroupNodeOrderRow): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO group_node_order (group_id, node_id, position) VALUES (?, ?, ?)`,
  ).bind(row.group_id, row.node_id, row.position)
}

export async function persistCatalogSnapshot(db: AppDatabase, snapshot: CatalogSnapshot, expectedRevision?: number, audit?: D1PreparedStatement): Promise<void> {
  const converted = convertCatalog(snapshot)
  const alreadyEncrypted = await readSettingMap(db, [CATALOG_ENCRYPTION_KEY])
  const encrypt = workerEnv.CATALOG_ENCRYPT_AT_REST === 'true' || alreadyEncrypted.get(CATALOG_ENCRYPTION_KEY) === true
  let nodes = converted.rows.nodes
  let variants = converted.rows.node_raw_variants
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
  const statements: D1PreparedStatement[] = [
    // A stale revision or a legacy import over P2 assignments aborts the whole batch.
    ...(expectedRevision === undefined ? [db.prepare(`INSERT INTO system_settings (key, value, updated_at)
      SELECT 'catalog_import_conflict', NULL, ? WHERE EXISTS (SELECT 1 FROM subscription_nodes)
        ${planImportGuard}`).bind(meta.updatedAt)] : [db.prepare(`INSERT INTO system_settings (key, value, updated_at)
      SELECT 'catalog_write_conflict', NULL, ?
      WHERE COALESCE((SELECT json_extract(value, '$') FROM system_settings WHERE key = ?), 0) != ?`)
      .bind(meta.updatedAt, CATALOG_SETTING_KEYS.revision, expectedRevision)]),
    ...(audit ? [audit] : []),
    ...(encrypt ? [upsertSettingStatement(db, CATALOG_ENCRYPTION_KEY, true, meta.updatedAt)] : [
      db.prepare(`INSERT INTO system_settings (key, value, updated_at)
        SELECT 'catalog_write_conflict', NULL, ? WHERE EXISTS (SELECT 1 FROM system_settings WHERE key=? AND value='true')`)
        .bind(meta.updatedAt, CATALOG_ENCRYPTION_KEY),
    ]),
    db.prepare('DELETE FROM group_node_order'),
    db.prepare('DELETE FROM group_nodes'),
    db.prepare('DELETE FROM group_sources'),
    db.prepare('DELETE FROM node_raw_variants'),
    db.prepare('DELETE FROM nodes'),
    deleteMissing(db, 'sources', converted.rows.sources.map((row) => row.id)),
    ...converted.rows.sources.map((row) => sourceInsert(db, row)),
    ...nodes.map((row) => nodeInsert(db, row)),
    db.prepare('DELETE FROM subscription_nodes WHERE NOT EXISTS (SELECT 1 FROM nodes WHERE id = subscription_nodes.node_id)'),
    // Plan membership follows node identity: drop members whose node left
    // the catalog, then materialize source auto-include rules for the new
    // catalog state. Excluded members are never resurrected by auto-include.
    ...(hasPlanNodeMembers ? [
      db.prepare('DELETE FROM plan_node_members WHERE NOT EXISTS (SELECT 1 FROM nodes WHERE id = plan_node_members.node_id)'),
      db.prepare(`INSERT OR IGNORE INTO plan_node_members
        (plan_id, node_id, relation, position, origin, created_at, updated_at)
        SELECT r.plan_id, n.id, 'included', 0, 'auto', ?, ?
        FROM plan_source_rules r
        JOIN nodes n ON n.enabled = 1
          AND EXISTS (SELECT 1 FROM json_each(n.source_ids) WHERE value = r.source_id)
        WHERE r.auto_include = 1
          AND (r.regions IS NULL OR n.region_label IN (SELECT value FROM json_each(r.regions)))
          AND NOT EXISTS (SELECT 1 FROM plan_node_members m
            WHERE m.plan_id = r.plan_id AND m.node_id = n.id)`).bind(meta.updatedAt, meta.updatedAt),
    ] : []),
    ...variants.map((row) => variantInsert(db, row)),
    ...converted.rows.groups.map((row) => groupInsert(db, row)),
    ...snapshot.sources.filter((row) => row.sync).map((row) =>
      db.prepare('UPDATE sources SET sync_metadata = ? WHERE id = ?').bind(JSON.stringify(row.sync), row.id)),
    ...snapshot.nodes.filter((row) => row.sourceFingerprint || row.displayNameOverride || row.tags || row.region || row.lastSeenAt || row.missingSince || row.originNodeId).map((row) => {
      const { sourceFingerprint, originNodeId, displayNameOverride, tags, region, lastSeenAt, missingSince } = row
      return db.prepare('UPDATE nodes SET source_metadata = ? WHERE id = ?').bind(
        JSON.stringify({ sourceFingerprint, originNodeId, displayNameOverride, tags, region, lastSeenAt, missingSince }), row.id)
    }),
    ...snapshot.groups.filter((row) => row.rules).map((row) => db.prepare('UPDATE groups SET match_rules = ? WHERE id = ?')
      .bind(row.rules ? JSON.stringify(row.rules) : null, row.id)),
    // Guard group removal within the same transaction as the snapshot write.
    ...(expectedRevision === undefined || !hasPlanDefinitions ? [] : [db.prepare(`INSERT INTO system_settings (key, value, updated_at)
      SELECT '', 'null', ?
      WHERE EXISTS (
        SELECT id FROM groups WHERE id NOT IN (SELECT value FROM json_each(?))
        AND id IN (
          SELECT group_id FROM plan_node_groups
        )
      )`).bind(meta.updatedAt, JSON.stringify(snapshot.groups.map(({ id }) => id)))]),
    deleteMissing(db, 'groups', converted.rows.groups.map((row) => row.id)),
    ...converted.rows.group_sources.map((row) => groupSourceInsert(db, row)),
    ...converted.rows.group_nodes.map((row) => groupNodeInsert(db, row)),
    ...converted.rows.group_node_order.map((row) => groupOrderInsert(db, row)),
    upsertSettingStatement(db, CATALOG_SETTING_KEYS.schemaVersion, meta.schemaVersion, meta.updatedAt),
    upsertSettingStatement(db, CATALOG_SETTING_KEYS.revision, meta.revision, meta.updatedAt),
    upsertSettingStatement(db, CATALOG_SETTING_KEYS.updatedAt, meta.updatedAt, meta.updatedAt),
    upsertSettingStatement(db, CATALOG_SETTING_KEYS.nextSourceId, meta.nextSourceId, meta.updatedAt),
    upsertSettingStatement(db, CATALOG_SETTING_KEYS.nextNodeId, meta.nextNodeId, meta.updatedAt),
    upsertSettingStatement(db, CATALOG_SETTING_KEYS.nextGroupId, meta.nextGroupId, meta.updatedAt),
    upsertSettingStatement(db, CATALOG_SETTING_KEYS.entityOrder, {
      sources: meta.sourceOrder,
      nodes: meta.nodeOrder,
      groups: meta.groupOrder,
    }, meta.updatedAt),
  ]
  await batch(db, statements)
}
