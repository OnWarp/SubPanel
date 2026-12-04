import { apiError } from '../platform/api-error.js'
import { decodeSettingJson, getSetting } from '../db/settings-repository.js'
import { queryFirst, type AppDatabase } from '../db/db.js'
import { isIpAddress } from '../domains/probe-guard.js'

export type SiteProtocol = 'http' | 'https'
export type SiteSettingsSource = 'site_settings' | 'legacy'

export type SiteSettings = {
  siteName: string
  siteShortName: string
  siteDescription: string
  primaryDomainId: string | null
  subscriptionDomainId: string | null
  basePath: string
  protocol: SiteProtocol
  trustedProxies: string[]
  version: number
  updatedBy: string | null
  updatedAt: string | null
  source: SiteSettingsSource
}

export type SiteSettingsPatch = {
  siteName?: string
  siteShortName?: string
  siteDescription?: string
  primaryDomainId?: string
  subscriptionDomainId?: string
  basePath?: string
  trustedProxies?: string[]
  version?: number
}

type StoredRow = {
  siteName: string
  siteShortName: string
  siteDescription: string
  primaryDomainId: string | null
  subscriptionDomainId: string | null
  basePath: string
  protocol: string
  trustedProxies: string
  version: number
  updatedBy: string | null
  updatedAt: string
}

const ROW_SQL = `SELECT site_name AS siteName, site_short_name AS siteShortName,
  site_description AS siteDescription, primary_domain_id AS primaryDomainId,
  subscription_domain_id AS subscriptionDomainId, base_path AS basePath, protocol,
  trusted_proxies AS trustedProxies, version, updated_by AS updatedBy, updated_at AS updatedAt
  FROM site_settings WHERE id = 'default'`

const DOMAIN_ID = /^dom_[A-Za-z0-9_-]+$/u

function missingTable(error: unknown, table: string): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return new RegExp(`no such table: (?:main\\.)?${table}\\b`, 'iu').test(message)
}

function versionConflict(usedIfMatch: boolean) {
  return usedIfMatch
    ? apiError(412, 'PRECONDITION_FAILED', '站点配置版本不匹配')
    : apiError(409, 'VERSION_CONFLICT', '站点配置版本不匹配')
}

function invalid(field: string, message: string) {
  return apiError(400, 'VALIDATION_FAILED', message, { field })
}

function codePointLength(value: string): number {
  return [...value].length
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function rejectMarkup(value: string, field: string): void {
  if (value.includes('<') || value.includes('>') || hasControlCharacter(value) || /javascript:/iu.test(value)) {
    throw invalid(field, '该字段不支持 HTML 或控制字符')
  }
}

const MAX_PROXIES = 32

export function parseTrustedProxyList(values: readonly string[]): string[] {
  if (values.length > MAX_PROXIES) throw invalid('trustedProxies', '可信代理不能超过 32 个')
  const unique: string[] = []
  for (const raw of values) {
    if (typeof raw !== 'string') throw invalid('trustedProxies', '可信代理必须是单个 IP 地址')
    const value = raw.trim().toLowerCase()
    if (!value || value.includes('/') || value.includes('%') || !isIpAddress(value)) {
      throw invalid('trustedProxies', '可信代理必须是单个 IP 地址')
    }
    if (!unique.includes(value)) unique.push(value)
  }
  const stored = unique.join(',')
  if (stored.length > 1024) throw invalid('trustedProxies', '可信代理列表过长')
  return unique
}

export function normalizeBasePath(value: string): string {
  const trimmed = value.trim()
  if (trimmed === '' || trimmed === '/') return ''
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.length > 128) {
    throw invalid('basePath', '路径前缀无效')
  }
  if (/[?#\\\s]/u.test(trimmed) || trimmed.includes('..') || trimmed.includes('//')) {
    throw invalid('basePath', '路径前缀无效')
  }
  const stripped = trimmed.replace(/\/+$/u, '')
  if (stripped === '' || !stripped.startsWith('/')) throw invalid('basePath', '路径前缀无效')
  return stripped
}

function textField(value: string, field: string, max: number, required: boolean): string {
  const trimmed = value.trim()
  rejectMarkup(trimmed, field)
  const length = codePointLength(trimmed)
  if (required && length < 1) throw invalid(field, '不能为空')
  if (length > max) throw invalid(field, `不能超过 ${max} 个字符`)
  return trimmed
}

export function parseIfMatch(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const match = /^(?:W\/)?"(0|[1-9]\d*)"$/u.exec(value.trim())
  if (!match) throw apiError(400, 'INVALID_IF_MATCH', 'If-Match 无效')
  return Number(match[1])
}

export async function hasSiteSettingsTable(db: AppDatabase): Promise<boolean> {
  const row = await db.prepare(
    "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'site_settings'",
  ).first<{ ok: number }>()
  return row?.ok === 1
}

export function sitePrimaryPointerStatement(db: AppDatabase, purpose: 'panel' | 'subscription', id: string, now: string) {
  return db.prepare(`UPDATE site_settings SET
      primary_domain_id = CASE WHEN ? = 'panel' THEN ? ELSE primary_domain_id END,
      subscription_domain_id = CASE WHEN ? = 'subscription' THEN ? ELSE subscription_domain_id END,
      version = version + 1,
      updated_at = ?
    WHERE id = 'default' AND EXISTS (
      SELECT 1 FROM domain_bindings WHERE id = ? AND purpose = ? AND is_primary = 1
    )`).bind(purpose, id, purpose, id, now, id, purpose)
}

export async function readTrustedProxies(db: AppDatabase): Promise<string[]> {
  try {
    const row = await db.prepare(
      "SELECT trusted_proxies AS value FROM site_settings WHERE id = 'default'",
    ).first<{ value: string }>()
    return (row?.value ?? '').split(',').map((item) => item.trim()).filter(Boolean)
  } catch (error) {
    if (missingTable(error, 'site_settings')) return []
    throw error
  }
}

export async function readSiteSettingsRow(db: AppDatabase): Promise<StoredRow | null> {
  try {
    return await queryFirst<StoredRow>(db.prepare(ROW_SQL))
  } catch (error) {
    if (missingTable(error, 'site_settings')) return null
    throw error
  }
}

function toView(row: StoredRow): SiteSettings {
  return {
    siteName: row.siteName,
    siteShortName: row.siteShortName,
    siteDescription: row.siteDescription,
    primaryDomainId: row.primaryDomainId,
    subscriptionDomainId: row.subscriptionDomainId,
    basePath: row.basePath,
    protocol: row.protocol === 'http' ? 'http' : 'https',
    trustedProxies: (row.trustedProxies ?? '').split(',').map((item) => item.trim()).filter(Boolean),
    version: row.version,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt,
    source: 'site_settings',
  }
}

async function legacyDomainId(db: AppDatabase, purpose: 'panel' | 'subscription'): Promise<string | null> {
  try {
    const row = await db.prepare(
      'SELECT id FROM domain_bindings WHERE purpose = ? AND is_primary = 1',
    ).bind(purpose).first<{ id: string }>()
    if (row?.id) return row.id
  } catch (error) {
    if (!missingTable(error, 'domain_bindings')) throw error
  }
  try {
    const key = purpose === 'panel' ? 'primary_panel_domain_id' : 'primary_subscription_domain_id'
    const raw = await getSetting(db, key)
    if (!raw) return null
    const value = decodeSettingJson(raw)
    return typeof value === 'string' && value.length > 0 ? value : null
  } catch {
    return null
  }
}

async function legacyView(db: AppDatabase): Promise<SiteSettings> {
  const [primaryDomainId, subscriptionDomainId] = await Promise.all([
    legacyDomainId(db, 'panel'),
    legacyDomainId(db, 'subscription'),
  ])
  return {
    siteName: 'SubPanel',
    siteShortName: '',
    siteDescription: '',
    primaryDomainId,
    subscriptionDomainId,
    basePath: '',
    protocol: 'https',
    trustedProxies: [],
    version: 0,
    updatedBy: null,
    updatedAt: null,
    source: 'legacy',
  }
}

async function requireAssignable(db: AppDatabase, purpose: 'panel' | 'subscription', id: string): Promise<void> {
  if (!DOMAIN_ID.test(id)) {
    throw invalid(purpose === 'panel' ? 'primaryDomainId' : 'subscriptionDomainId', '域名不可用')
  }
  const row = await db.prepare(`SELECT b.id FROM domain_bindings b
    JOIN domains d ON d.id = b.domain_id
    WHERE b.id = ? AND b.purpose = ? AND b.enabled = 1
      AND d.verification_status = 'verified' AND d.verified_at IS NOT NULL
      AND d.retired_at IS NULL
      AND (d.access_scope = 'both' OR d.access_scope = ?)`).bind(id, purpose, purpose).first<{ id: string }>()
  if (!row) throw invalid(purpose === 'panel' ? 'primaryDomainId' : 'subscriptionDomainId', '域名须已验证并启用')
}

function promoteStatements(
  db: AppDatabase,
  purpose: 'panel' | 'subscription',
  id: string,
  currentId: string | null,
  version: number,
  now: string,
) {
  return [
    db.prepare(`UPDATE domain_bindings SET is_primary = 0, updated_at = ?
      WHERE id = ? AND is_primary = 1 AND EXISTS (
        SELECT 1 FROM domain_bindings b JOIN domains d ON d.id = b.domain_id
        WHERE b.id = ? AND b.purpose = ? AND b.enabled = 1
          AND d.verification_status = 'verified' AND d.verified_at IS NOT NULL
          AND d.retired_at IS NULL
          AND (d.access_scope = 'both' OR d.access_scope = ?)
      ) AND (SELECT version FROM site_settings WHERE id = 'default') = ?`)
      .bind(now, currentId, id, purpose, purpose, version),
    db.prepare(`UPDATE domain_bindings SET is_primary = 1, updated_at = ?
      WHERE id = ? AND purpose = ? AND enabled = 1 AND (? IS NULL OR changes() = 1)
        AND NOT EXISTS (SELECT 1 FROM domain_bindings WHERE purpose = ? AND is_primary = 1)
        AND EXISTS (
          SELECT 1 FROM domains WHERE domains.id = domain_bindings.domain_id
            AND verification_status = 'verified' AND verified_at IS NOT NULL
            AND retired_at IS NULL
            AND (access_scope = 'both' OR access_scope = ?)
        )
        AND (SELECT version FROM site_settings WHERE id = 'default') = ?`)
      .bind(now, id, purpose, currentId, purpose, purpose, version),
  ]
}

export class SiteSettingsService {
  private readonly db: AppDatabase

  constructor(db: AppDatabase) {
    this.db = db
  }

  async get(): Promise<SiteSettings> {
    const row = await readSiteSettingsRow(this.db)
    return row ? toView(row) : legacyView(this.db)
  }

  async update(
    actorId: string,
    patch: SiteSettingsPatch,
    precondition: { ifMatch?: number; version?: number },
  ): Promise<{ previous: SiteSettings; settings: SiteSettings }> {
    const row = await readSiteSettingsRow(this.db)
    if (!row) throw apiError(409, 'SITE_SETTINGS_MISSING', '站点配置尚未迁移')
    const current = toView(row)
    const ifMatch = precondition.ifMatch
    const bodyVersion = precondition.version
    if (ifMatch === undefined && bodyVersion === undefined) {
      throw apiError(400, 'VERSION_REQUIRED', '更新必须携带 version 或 If-Match')
    }
    if (ifMatch !== undefined && bodyVersion !== undefined && ifMatch !== bodyVersion) {
      throw apiError(400, 'VERSION_MISMATCH', 'version 与 If-Match 不一致')
    }
    const expected = ifMatch ?? bodyVersion!
    const usedIfMatch = ifMatch !== undefined
    if (current.version !== expected) throw versionConflict(usedIfMatch)

    const fields = ['siteName', 'siteShortName', 'siteDescription', 'primaryDomainId', 'subscriptionDomainId', 'basePath', 'trustedProxies'] as const
    if (!fields.some((field) => patch[field] !== undefined)) throw invalid('body', '至少修改一个字段')

    const next: SiteSettings = { ...current }
    if (patch.trustedProxies !== undefined) next.trustedProxies = parseTrustedProxyList(patch.trustedProxies)
    if (patch.siteName !== undefined) next.siteName = textField(patch.siteName, 'siteName', 64, true)
    if (patch.siteShortName !== undefined) next.siteShortName = textField(patch.siteShortName, 'siteShortName', 24, false)
    if (patch.siteDescription !== undefined) next.siteDescription = textField(patch.siteDescription, 'siteDescription', 300, false)
    if (patch.basePath !== undefined) next.basePath = normalizeBasePath(patch.basePath)
    if (patch.primaryDomainId !== undefined) {
      await requireAssignable(this.db, 'panel', patch.primaryDomainId)
      next.primaryDomainId = patch.primaryDomainId
    }
    if (patch.subscriptionDomainId !== undefined) {
      await requireAssignable(this.db, 'subscription', patch.subscriptionDomainId)
      next.subscriptionDomainId = patch.subscriptionDomainId
    }

    const now = new Date().toISOString()
    const statements = []
    const panelChanged = next.primaryDomainId !== current.primaryDomainId
    const subscriptionChanged = next.subscriptionDomainId !== current.subscriptionDomainId
    if (panelChanged && next.primaryDomainId) {
      const primary = await this.db.prepare(
        "SELECT id FROM domain_bindings WHERE purpose = 'panel' AND is_primary = 1",
      ).first<{ id: string }>()
      if (primary?.id !== next.primaryDomainId) {
        statements.push(...promoteStatements(this.db, 'panel', next.primaryDomainId, primary?.id ?? null, expected, now))
      }
    }
    if (subscriptionChanged && next.subscriptionDomainId) {
      const primary = await this.db.prepare(
        "SELECT id FROM domain_bindings WHERE purpose = 'subscription' AND is_primary = 1",
      ).first<{ id: string }>()
      if (primary?.id !== next.subscriptionDomainId) {
        statements.push(...promoteStatements(this.db, 'subscription', next.subscriptionDomainId, primary?.id ?? null, expected, now))
      }
    }
    statements.push(this.db.prepare(`UPDATE site_settings SET
        site_name = ?, site_short_name = ?, site_description = ?,
        primary_domain_id = ?, subscription_domain_id = ?, base_path = ?, trusted_proxies = ?,
        version = version + 1, updated_by = ?, updated_at = ?
      WHERE id = 'default' AND version = ?
        AND (? = 0 OR EXISTS (
          SELECT 1 FROM domain_bindings WHERE id = ? AND purpose = 'panel' AND is_primary = 1
        ))
        AND (? = 0 OR EXISTS (
          SELECT 1 FROM domain_bindings WHERE id = ? AND purpose = 'subscription' AND is_primary = 1
        ))`).bind(
      next.siteName,
      next.siteShortName,
      next.siteDescription,
      next.primaryDomainId,
      next.subscriptionDomainId,
      next.basePath,
      next.trustedProxies.join(','),
      actorId,
      now,
      expected,
      panelChanged ? 1 : 0,
      next.primaryDomainId,
      subscriptionChanged ? 1 : 0,
      next.subscriptionDomainId,
    ))
    const results = await this.db.batch(statements)
    if (!results[results.length - 1]?.meta.changes) throw versionConflict(usedIfMatch)
    const settings = await this.get()
    return { previous: current, settings }
  }
}
