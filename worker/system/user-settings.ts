import { z } from 'zod'
import type { Context } from 'hono'
import { defaultHomeShortcuts, validateHomeShortcutItems } from '../../shared/home-shortcuts.js'
import { defaultUserMobileNavigation, isValidUserMobileNavigation } from '../../shared/user-mobile-navigation.js'
import {
  USER_SETTINGS_REVISION_KEY,
  defaultShareSettingsSummary,
  effectiveUserSettings,
  prepareUserSettingsUpdate,
  sameSettingValue,
  userSettingDefinitions,
  type UserEffectiveSettings,
  type UserSettingDefinition,
  type UserSettingFieldState,
  type UserSettingsDocument,
} from '../../shared/user-settings-registry.js'
import { parseSnapshotDocument, readSnapshot, snapshotStatement, type SnapshotSource } from './user-settings-snapshot-store.js'
import type { AppEnv } from '../app-env.js'
import { auditStatement } from '../admin/audit.js'
import { decodeSettingJson, getShareSettings } from '../db/settings-repository.js'
import { apiError } from '../platform/api-error.js'

export const userSettingsInput = z.strictObject({
  expectedRevision: z.number().int().nonnegative(),
  changes: z.record(z.string(), z.unknown()),
})

export const userSettingsRollbackInput = z.strictObject({
  expectedRevision: z.number().int().nonnegative(),
  snapshotId: z.number().int().positive(),
})

function missingTable(cause: unknown, table: string): boolean {
  const message = cause instanceof Error ? cause.message : String(cause)
  return new RegExp(`no such table: (?:main\\.)?${table}\\b`, 'u').test(message)
}

function readRevision(raw: string | null): number {
  if (raw === null) return 0
  try {
    const value = decodeSettingJson(raw)
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value
  } catch {
    // The row exists but is not an integer. Saving would hide that.
  }
  throw apiError(500, 'SETTINGS_CORRUPT', '用户端设置版本无法读取')
}

async function readRawSettings(db: D1Database, keys: readonly string[]): Promise<Map<string, string>> {
  const placeholders = keys.map(() => '?').join(', ')
  const listed = await db.prepare(
    `SELECT key, value FROM system_settings WHERE key IN (${placeholders})`,
  ).bind(...keys).all<{ key: string; value: string }>()
  return new Map(listed.results.map(row => [row.key, row.value]))
}

function readBoolean(raw: string | undefined, fallback: boolean): UserSettingFieldState {
  if (raw === undefined) return { value: fallback, source: 'default' }
  try {
    const value = decodeSettingJson(raw)
    if (typeof value === 'boolean') return { value, source: 'stored' }
  } catch {
    // Invalid JSON falls through to the default shown in the form.
  }
  return { value: fallback, source: 'invalid' }
}

function readChoice(raw: string | undefined, allowed: readonly string[], fallback: string): UserSettingFieldState {
  if (raw === undefined) return { value: fallback, source: 'default' }
  try {
    const value = decodeSettingJson(raw)
    if (typeof value === 'string' && allowed.includes(value)) return { value, source: 'stored' }
  } catch {
    // Same as a boolean that cannot be parsed.
  }
  return { value: fallback, source: 'invalid' }
}

function readStringList(raw: string | undefined, allowed: readonly string[]): UserSettingFieldState {
  if (raw === undefined) return { value: [], source: 'default' }
  try {
    const value = decodeSettingJson(raw)
    if (Array.isArray(value) && value.every(item => typeof item === 'string' && allowed.includes(item)) && new Set(value).size === value.length) {
      return { value: [...value].sort(), source: 'stored' }
    }
  } catch {
    // Stored list is corrupt; the form shows the empty default until an admin saves a valid list.
  }
  return { value: [], source: 'invalid' }
}

function readLegacyId(raw: string | undefined): UserSettingFieldState {
  if (raw === undefined) return { value: null, source: 'default' }
  try {
    const value = decodeSettingJson(raw)
    if (typeof value === 'string') return { value, source: 'stored' }
  } catch {
    // Legacy key is display-only.
  }
  return { value: null, source: 'invalid' }
}

function readNotificationsEnabled(raw: string | undefined): UserSettingFieldState {
  if (raw === undefined) return { value: false, source: 'default' }
  if (raw === 'true' || raw === 'false') return { value: raw === 'true', source: 'stored' }
  return { value: false, source: 'invalid' }
}

async function readNavigation(db: D1Database): Promise<UserSettingFieldState> {
  const fallback = [...defaultUserMobileNavigation]
  try {
    const row = await db.prepare(
      'SELECT schema_version, revision, items_json FROM user_navigation_settings WHERE key = ?',
    ).bind('user_mobile_navigation').first<{ schema_version: number; revision: number; items_json: string }>()
    if (!row) return { value: fallback, source: 'default', detail: { revision: 0, schemaVersion: 1 } }
    let stored: unknown = null
    try {
      stored = JSON.parse(row.items_json)
    } catch {
      stored = null
    }
    const valid = isValidUserMobileNavigation(stored) && row.schema_version === 1
    return {
      value: valid ? stored : fallback,
      source: valid ? 'stored' : 'invalid',
      detail: { revision: row.revision, schemaVersion: row.schema_version, stored },
    }
  } catch (cause) {
    if (missingTable(cause, 'user_navigation_settings')) {
      return { value: fallback, source: 'default', detail: { revision: 0, schemaVersion: 1 } }
    }
    throw cause
  }
}

async function readShortcuts(db: D1Database): Promise<UserSettingFieldState> {
  const fallback = defaultHomeShortcuts.map(item => ({ ...item }))
  try {
    const row = await db.prepare(
      'SELECT schema_version, revision, items_json FROM home_shortcuts_settings WHERE key = ?',
    ).bind('home_shortcuts').first<{ schema_version: number; revision: number; items_json: string }>()
    if (!row) return { value: fallback, source: 'default', detail: { revision: 0, schemaVersion: 1 } }
    let stored: unknown = null
    try {
      stored = JSON.parse(row.items_json)
    } catch {
      stored = null
    }
    const valid = validateHomeShortcutItems(stored) && row.schema_version === 1
    return {
      value: valid ? stored : fallback,
      source: valid ? 'stored' : 'invalid',
      detail: { revision: row.revision, schemaVersion: row.schema_version, stored },
    }
  } catch (cause) {
    if (missingTable(cause, 'home_shortcuts_settings')) {
      return { value: fallback, source: 'default', detail: { revision: 0, schemaVersion: 1 } }
    }
    throw cause
  }
}

async function readPlatforms(db: D1Database): Promise<UserSettingFieldState> {
  try {
    const listed = await db.prepare(
      'SELECT platform, display_name, enabled FROM subscription_platform_settings ORDER BY sort_order, platform',
    ).all<{ platform: string; display_name: string; enabled: number }>()
    return {
      value: listed.results.map(row => ({
        platform: row.platform,
        displayName: row.display_name,
        enabled: row.enabled === 1,
      })),
      source: 'stored',
    }
  } catch (cause) {
    if (missingTable(cause, 'subscription_platform_settings')) return { value: [], source: 'default' }
    throw cause
  }
}

async function readDomain(db: D1Database): Promise<UserSettingFieldState> {
  const empty = { hostname: null, origin: null, verified: false, enabled: false }
  try {
    const row = await db.prepare(`
      SELECT d.hostname, d.verified_at, b.enabled
      FROM domain_bindings b
      JOIN domains d ON d.id = b.domain_id
      WHERE b.purpose = 'subscription' AND b.is_primary = 1
    `).first<{ hostname: string; verified_at: string | null; enabled: number }>()
    if (!row) return { value: empty, source: 'default' }
    const verified = row.verified_at !== null
    const enabled = row.enabled === 1
    return {
      value: { hostname: row.hostname, origin: enabled && verified ? `https://${row.hostname}` : null, verified, enabled },
      source: 'stored',
    }
  } catch (cause) {
    if (missingTable(cause, 'domain_bindings') || missingTable(cause, 'domains')) return { value: empty, source: 'default' }
    throw cause
  }
}

async function readShare(db: D1Database, raw: string | undefined): Promise<UserSettingFieldState> {
  const fallback = { ...defaultShareSettingsSummary }
  if (raw === undefined) return { value: fallback, source: 'default' }
  try {
    const settings = await getShareSettings(db)
    return {
      value: {
        enabled: settings.enabled,
        createAllowed: settings.createAllowed,
        maxSharesPerSubscription: settings.maxSharesPerSubscription,
        maxActiveSharesPerUser: settings.maxActiveSharesPerUser,
        maxValidityDays: settings.maxValidityDays,
      },
      source: 'stored',
    }
  } catch {
    return { value: fallback, source: 'invalid' }
  }
}

async function readEnabledCounts(db: D1Database, table: 'notification_targets' | 'notification_rules'): Promise<UserSettingFieldState> {
  const empty = { total: 0, enabled: 0 }
  try {
    const row = await db.prepare(
      `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END), 0) AS enabled FROM ${table}`,
    ).first<{ total: number; enabled: number }>()
    return { value: { total: Number(row?.total ?? 0), enabled: Number(row?.enabled ?? 0) }, source: 'stored' }
  } catch (cause) {
    if (missingTable(cause, table)) return { value: empty, source: 'default' }
    throw cause
  }
}

async function readField(db: D1Database, definition: UserSettingDefinition, raw: Map<string, string>): Promise<UserSettingFieldState> {
  switch (definition.key) {
    case 'user_mobile_navigation': return readNavigation(db)
    case 'home_shortcuts': return readShortcuts(db)
    case 'subscription_platforms': return readPlatforms(db)
    case 'subscription_primary_domain': return readDomain(db)
    case 'share_settings': return readShare(db, raw.get(definition.key))
    case 'notifications_enabled': return readNotificationsEnabled(raw.get(definition.key))
    case 'notification_targets': return readEnabledCounts(db, 'notification_targets')
    case 'notification_rules': return readEnabledCounts(db, 'notification_rules')
    case 'primary_subscription_domain_id': return readLegacyId(raw.get(definition.key))
    default:
      break
  }
  if (definition.control.type === 'readonly_status' && definition.defaultValue && typeof definition.defaultValue === 'object' && 'present' in definition.defaultValue) {
    const present = raw.has(definition.key)
    return { value: { present }, source: present ? 'stored' : 'default' }
  }
  const stored = raw.get(definition.key)
  if (definition.control.type === 'switch') return readBoolean(stored, definition.defaultValue === true)
  if (definition.control.type === 'select') {
    return readChoice(stored, definition.control.options.map(option => option.value), String(definition.defaultValue))
  }
  if (definition.control.type === 'multi_select') {
    return readStringList(stored, definition.control.options.map(option => option.value))
  }
  return { value: definition.defaultValue, source: 'default' }
}

export async function readUserSettingsDocument(db: D1Database): Promise<UserSettingsDocument> {
  const systemKeys = [
    USER_SETTINGS_REVISION_KEY,
    ...userSettingDefinitions.filter(definition => definition.storage === 'system_settings').map(definition => definition.key),
  ]
  const raw = await readRawSettings(db, systemKeys)
  // The special fields (navigation, shortcuts, platforms, domain, share,
  // notification counts) each query D1; run them concurrently instead of
  // serialising ~8 round-trips into every settings load.
  const entries = await Promise.all(
    userSettingDefinitions.map(async definition => [definition.key, await readField(db, definition, raw)] as const),
  )
  const fields: Record<string, UserSettingFieldState> = Object.fromEntries(entries)
  return { schemaVersion: 1, revision: readRevision(raw.get(USER_SETTINGS_REVISION_KEY) ?? null), fields }
}

// Every input effectiveUserSettings reads lives in system_settings, so the
// user-side view needs one query — not the full admin document with its
// navigation/shortcuts/platforms/domain/share/count reads.
const effectiveSettingKeys = new Set([
  'user_settings.subscriptions.page_enabled',
  'user_settings.subscriptions.show_aggregate',
  'user_settings.subscriptions.show_per_plan',
  'user_settings.nodes.page_enabled',
  'user_settings.nodes.default_view',
  'user_settings.nodes.allow_view_switch',
  'user_settings.mine.show_subscription_summary',
  'user_settings.mine.show_redeem_entry',
  'user_settings.mine.show_app_download_entry',
  'user_settings.mine.show_notification_prefs_entry',
  'user_settings.redeem_allowed',
  'show_app_downloads',
  'user_settings.user_mail_enabled',
  'user_settings.user_mail_items',
])

/** Public, render-only view of the user-side settings (plan §4.3). Signed-in users only. */
export async function readUserEffectiveSettings(db: D1Database): Promise<UserEffectiveSettings> {
  const definitions = userSettingDefinitions.filter(definition => effectiveSettingKeys.has(definition.key))
  const raw = await readRawSettings(db, [USER_SETTINGS_REVISION_KEY, ...definitions.map(definition => definition.key)])
  const entries = await Promise.all(
    definitions.map(async definition => [definition.key, (await readField(db, definition, raw)).value] as const),
  )
  return effectiveUserSettings(Object.fromEntries(entries), readRevision(raw.get(USER_SETTINGS_REVISION_KEY) ?? null))
}

export async function getUserEffectiveSettings(c: Context<AppEnv>) {
  return c.json(await readUserEffectiveSettings(c.env.DB))
}

const pageEnabledLabels: Record<string, string> = {
  'user_settings.subscriptions.page_enabled': '订阅页',
  'user_settings.nodes.page_enabled': '节点页',
}

/** Cheap single-key read for request gates; a missing table, row or invalid value means enabled (the default). */
export async function readUserPageEnabled(db: D1Database, key: string): Promise<boolean> {
  try {
    const raw = await db.prepare('SELECT value FROM system_settings WHERE key = ?').bind(key)
      .first<{ value: string }>()
    if (!raw) return true
    try {
      return decodeSettingJson(raw.value) !== false
    } catch {
      return true
    }
  } catch {
    return true
  }
}

/** §6: a closed user page refuses authenticated reads while public subscription links keep working. */
export async function requireUserPageEnabled(db: D1Database, key: string): Promise<void> {
  if (!await readUserPageEnabled(db, key)) {
    throw apiError(403, 'USER_PAGE_DISABLED', `${pageEnabledLabels[key] ?? '该页面'}已被管理员关闭`)
  }
}

/** Site-wide redemption switch; a missing table, row or invalid value means allowed (the default). */
export async function readRedeemAllowed(db: D1Database): Promise<boolean> {
  try {
    const raw = await db.prepare('SELECT value FROM system_settings WHERE key = ?')
      .bind('user_settings.redeem_allowed').first<{ value: string }>()
    if (!raw) return true
    try {
      return decodeSettingJson(raw.value) !== false
    } catch {
      return true
    }
  } catch {
    return true
  }
}

/**
 * Site-wide redemption gate (plan §2 public features). Callers run it before
 * the redemption rate limiter so a disabled period consumes no attempt counts.
 */
export async function requireRedeemAllowed(db: D1Database): Promise<void> {
  if (!await readRedeemAllowed(db)) {
    throw apiError(403, 'REDEEM_DISABLED', '套餐兑换已被管理员关闭，请稍后再试')
  }
}

function revisionStatement(db: D1Database, next: number, expected: number, token: string) {
  const nextJson = JSON.stringify(next)
  const expectedJson = JSON.stringify(expected)
  // updated_at is a compare-and-swap token so a lost race cannot still write settings.
  if (expected === 0) {
    return db.prepare(`
      INSERT INTO system_settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
      WHERE system_settings.value = ?
    `).bind(USER_SETTINGS_REVISION_KEY, nextJson, token, expectedJson)
  }
  return db.prepare(`
    UPDATE system_settings SET value = ?, updated_at = ?
    WHERE key = ? AND value = ?
  `).bind(nextJson, token, USER_SETTINGS_REVISION_KEY, expectedJson)
}

function settingsStatement(db: D1Database, changes: Record<string, unknown>, next: number, token: string, now: string) {
  // One json_each-driven statement instead of a UNION ALL per key: the runtime
  // SQLite caps compound SELECT terms, which broke saves touching 6+ keys.
  // The value is stored double-encoded (JSON string of the JSON value), and
  // json_extract returns the inner text, matching the previous bind behaviour.
  const items = JSON.stringify(Object.entries(changes).map(([key, value]) => ({
    key, value: JSON.stringify(value), updated_at: now,
  })))
  const nextJson = JSON.stringify(next)
  const sql = `
    INSERT INTO system_settings (key, value, updated_at)
    SELECT json_extract(json_each.value, '$.key'), json_extract(json_each.value, '$.value'), json_extract(json_each.value, '$.updated_at')
    FROM json_each(?)
    WHERE (SELECT value FROM system_settings WHERE key = ?) = ?
      AND (SELECT updated_at FROM system_settings WHERE key = ?) = ?
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
    WHERE (SELECT value FROM system_settings WHERE key = ?) = ?
      AND (SELECT updated_at FROM system_settings WHERE key = ?) = ?
  `
  return db.prepare(sql).bind(items,
    USER_SETTINGS_REVISION_KEY, nextJson, USER_SETTINGS_REVISION_KEY, token,
    USER_SETTINGS_REVISION_KEY, nextJson, USER_SETTINGS_REVISION_KEY, token)
}

async function conflict(db: D1Database) {
  const current = await readUserSettingsDocument(db)
  return apiError(409, 'USER_SETTINGS_CONFLICT', '用户端设置已由其他人更新', {
    currentRevision: current.revision,
    current,
  })
}

/** In-memory after-state used for the snapshot row written in the same batch. */
function documentWithChanges(
  before: UserSettingsDocument,
  changes: Record<string, unknown>,
  revision: number,
  extraFields: Record<string, UserSettingFieldState> = {},
): UserSettingsDocument {
  const fields: Record<string, UserSettingFieldState> = { ...before.fields, ...extraFields }
  for (const [key, value] of Object.entries(changes)) {
    fields[key] = { value, source: 'stored' }
  }
  return { schemaVersion: 1, revision, fields }
}

/** Field-level diff between two documents, labeled from the registry (plan §5 迁移后对比). */
export function diffUserSettingsDocuments(target: UserSettingsDocument, current: UserSettingsDocument) {
  return userSettingDefinitions.flatMap(definition => {
    const targetValue = target.fields[definition.key]?.value
    const currentValue = current.fields[definition.key]?.value
    if (sameSettingValue(targetValue, currentValue)) return []
    return [{
      key: definition.key,
      label: definition.label,
      section: definition.section,
      snapshotValue: targetValue,
      currentValue,
    }]
  })
}

function restoreListStatement(
  db: D1Database,
  table: 'user_navigation_settings' | 'home_shortcuts_settings',
  key: string,
  items: unknown,
  expectedRevision: number,
  now: string,
  actor: string,
) {
  const schemaVersion = 1
  const revision = expectedRevision + 1
  const json = JSON.stringify(items)
  if (expectedRevision === 0) {
    return db.prepare(`
      INSERT INTO ${table} (key, schema_version, items_json, revision, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO NOTHING
    `).bind(key, schemaVersion, json, revision, now, actor)
  }
  return db.prepare(`
    UPDATE ${table} SET items_json = ?, revision = ?, updated_at = ?, updated_by = ?
    WHERE key = ? AND revision = ? AND schema_version = ?
  `).bind(json, revision, now, actor, key, expectedRevision, schemaVersion)
}

/**
 * plan §5 回滚快照: restore a snapshotted version as a NEW revision. The revision
 * counter only moves forward and every step is audited, so post-launch admin
 * changes are never overwritten in place — the rollback itself is the newest
 * version and the snapshot history stays intact.
 */
export async function rollbackUserSettings(
  db: D1Database,
  actor: string,
  input: z.infer<typeof userSettingsRollbackInput>,
  auditDetail: Record<string, unknown> = {},
) {
  const before = await readUserSettingsDocument(db)
  if (before.revision !== input.expectedRevision) throw await conflict(db)
  const row = await readSnapshot(db, input.snapshotId)
  const target = row ? parseSnapshotDocument(row) : null
  if (!row || !target) throw apiError(404, 'SNAPSHOT_NOT_FOUND', '未找到该版本快照')

  const current = Object.fromEntries(Object.entries(before.fields).map(([key, field]) => [key, field.value]))
  const targetValues = Object.fromEntries(Object.entries(target.fields).map(([key, field]) => [key, field.value]))
  const changes: Record<string, unknown> = {}
  for (const definition of userSettingDefinitions) {
    if (!definition.writable) continue
    if (!sameSettingValue(current[definition.key], targetValues[definition.key])) {
      changes[definition.key] = targetValues[definition.key]
    }
  }
  const listRestores = ([
    { field: 'user_mobile_navigation', table: 'user_navigation_settings', key: 'user_mobile_navigation' },
    { field: 'home_shortcuts', table: 'home_shortcuts_settings', key: 'home_shortcuts' },
  ] as const).filter(entry => !sameSettingValue(current[entry.field], targetValues[entry.field]))

  if (Object.keys(changes).length === 0 && listRestores.length === 0) return before

  const prepared = prepareUserSettingsUpdate(current, changes)
  if (!prepared.ok) {
    throw apiError(400, 'VALIDATION_FAILED', prepared.message, { fieldErrors: prepared.fieldErrors })
  }

  const now = new Date().toISOString()
  const token = `${now}#${crypto.randomUUID()}`
  const next = input.expectedRevision + 1
  const beforeFields: Record<string, unknown> = {}
  const afterFields: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(prepared.changes)) {
    beforeFields[key] = current[key]
    afterFields[key] = value
  }
  const extraFields: Record<string, UserSettingFieldState> = {}
  const restoreStatements = listRestores.map(entry => {
    const storedRevision = Number(before.fields[entry.field]?.detail?.revision ?? 0)
    extraFields[entry.field] = {
      value: targetValues[entry.field],
      source: 'stored',
      detail: { revision: storedRevision + 1, schemaVersion: 1 },
    }
    beforeFields[entry.field] = current[entry.field]
    afterFields[entry.field] = targetValues[entry.field]
    return restoreListStatement(db, entry.table, entry.key, targetValues[entry.field], storedRevision, now, actor)
  })
  const afterDocument = documentWithChanges(before, prepared.changes, next, extraFields)
  const statements = [
    revisionStatement(db, next, input.expectedRevision, token),
    auditStatement(db, actor, 'put.system.user-settings.rollback', 'system', 'user_settings', {
      before: { revision: input.expectedRevision, fields: beforeFields },
      after: { revision: next, fields: afterFields },
      rollback: { snapshotId: row.id, snapshotRevision: row.revision, source: row.source as SnapshotSource },
      ...auditDetail,
    }, now, true),
    // settingsStatement needs at least one change row; a list-only rollback skips it.
    ...(Object.keys(prepared.changes).length > 0 ? [settingsStatement(db, prepared.changes, next, token, now)] : []),
    ...restoreStatements,
    snapshotStatement(db, afterDocument, 'user-settings', actor, now, {
      where: 'SELECT 1 FROM system_settings WHERE key = ? AND value = ?',
      binds: [USER_SETTINGS_REVISION_KEY, JSON.stringify(next)],
    }),
  ]
  const results = await db.batch(statements)
  if (!results[0] || results[0].meta.changes !== 1) throw await conflict(db)
  const restoreStart = 2 + (Object.keys(prepared.changes).length > 0 ? 1 : 0)
  for (let index = 0; index < restoreStatements.length; index++) {
    const result = results[restoreStart + index]
    if (!result || result.meta.changes !== 1) throw await conflict(db)
  }
  return readUserSettingsDocument(db)
}

export async function writeUserSettings(
  db: D1Database,
  actor: string,
  input: z.infer<typeof userSettingsInput>,
  auditDetail: Record<string, unknown> = {},
) {
  const before = await readUserSettingsDocument(db)
  if (before.revision !== input.expectedRevision) throw await conflict(db)
  const current = Object.fromEntries(Object.entries(before.fields).map(([key, field]) => [key, field.value]))
  const prepared = prepareUserSettingsUpdate(current, input.changes)
  if (!prepared.ok) {
    throw apiError(400, 'VALIDATION_FAILED', prepared.message, { fieldErrors: prepared.fieldErrors })
  }
  if (Object.keys(prepared.changes).length === 0) return before

  const now = new Date().toISOString()
  const token = `${now}#${crypto.randomUUID()}`
  const next = input.expectedRevision + 1
  const beforeFields: Record<string, unknown> = {}
  const afterFields: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(prepared.changes)) {
    beforeFields[key] = current[key]
    afterFields[key] = value
  }
  const [revisionResult] = await db.batch([
    revisionStatement(db, next, input.expectedRevision, token),
    auditStatement(db, actor, 'put.system.user-settings', 'system', 'user_settings', {
      before: { revision: input.expectedRevision, fields: beforeFields },
      after: { revision: next, fields: afterFields },
      ...auditDetail,
    }, now, true),
    settingsStatement(db, prepared.changes, next, token, now),
    // plan §5: keep a verification-period snapshot of every saved version.
    snapshotStatement(db, documentWithChanges(before, prepared.changes, next), 'user-settings', actor, now, {
      where: 'SELECT 1 FROM system_settings WHERE key = ? AND value = ?',
      binds: [USER_SETTINGS_REVISION_KEY, JSON.stringify(next)],
    }),
  ])
  if (!revisionResult || revisionResult.meta.changes !== 1) throw await conflict(db)
  return readUserSettingsDocument(db)
}
