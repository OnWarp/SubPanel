import { planBatchAborted, requireInBatch } from '../plans/service.js'
import { VERIFY_FAILURES } from './verification-contract.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { type AppDatabase, queryFirst } from '../db/db.js'
import { decodeSettingJson, getSetting, putSetting } from '../db/settings-repository.js'
import { subscriptionLinks, subscriptionPath } from '../delivery/links.js'
import { fromBase64Url, signHmac, toBase64Url, verifyHmac } from '../platform/crypto.js'
import { hasSiteSettingsTable, sitePrimaryPointerStatement } from '../site/settings-service.js'
import { configuredOrigin, SiteUrlService } from '../site/urls.js'
import { assessResolution } from './probe-guard.js'
import { listPlatformSettings } from './service.js'

export type DomainKind = 'panel' | 'subscription'
export type AccessScope = 'panel' | 'subscription' | 'both'
type VerificationStatus = 'pending' | 'verified' | 'failed'

type DomainRow = {
  id: string
  bindingUpdatedAt: string
  domainId: string
  hostname: string
  purpose: DomainKind
  note: string
  enabled: number
  isPrimary: number
  verificationStatus: VerificationStatus
  verifiedAt: string | null
  lastCheckAt: string | null
  lastCheckError: string | null
  lastCheckResult: string | null
  accessScope: AccessScope
  verificationMethod: string
  retiredAt: string | null
  createdAt: string
  updatedAt: string
}

const SAFE_CHECK_ERRORS = new Set<string>(VERIFY_FAILURES)

function toBinding({ bindingUpdatedAt: _bindingVersion, domainId: _, enabled, isPrimary, lastCheckError, retiredAt, ...row }: DomainRow) {
  return {
    ...row,
    retiredAt,
    enabled: enabled === 1,
    isPrimary: isPrimary === 1,
    status: retiredAt ? 'retired' as const : row.verificationStatus,
    health: row.verificationStatus,
    lastCheckError: lastCheckError && !SAFE_CHECK_ERRORS.has(lastCheckError) ? 'LEGACY_CHECK_FAILED' : lastCheckError,
  }
}

export type DomainBinding = ReturnType<typeof toBinding>

const BINDINGS = `SELECT b.id, b.domain_id AS domainId, d.hostname, b.updated_at AS bindingUpdatedAt, b.purpose, b.note, b.enabled,
  b.is_primary AS isPrimary, d.verification_status AS verificationStatus, d.verified_at AS verifiedAt,
  d.last_checked_at AS lastCheckAt, d.last_error_code AS lastCheckError, d.last_check_result AS lastCheckResult,
  d.access_scope AS accessScope, d.verification_method AS verificationMethod, d.retired_at AS retiredAt,
  b.created_at AS createdAt, MAX(b.updated_at, d.updated_at) AS updatedAt
  FROM domain_bindings b JOIN domains d ON d.id = b.domain_id`

const conflict = () => apiError(409, 'VERSION_CONFLICT', '域名配置已更改，请刷新后重试')
const notVerified = () => apiError(409, 'NOT_VERIFIED', '域名须先通过验证')
const protectedPrimary = () => apiError(409, 'PRIMARY_PROTECTED', '请先指定新的主域名')
const lastDomain = (purpose: DomainKind) => apiError(409, 'LAST_DOMAIN_REQUIRED', purpose === 'panel'
  ? '必须保留至少一个可访问的管理面板域名'
  : '必须保留一个有效订阅域名')

const HOSTNAME_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const TICKET_MS = 10 * 60 * 1000

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x20 || code === 0x7f) return true
  }
  return false
}

function isIpHostname(value: string): boolean {
  if (value.includes(':')) return true
  const parts = value.split('.')
  return parts.length === 4 && parts.every((part) => /^\d{1,3}$/u.test(part))
}

/**
 * Bare hostname only: trim, strip one trailing DNS root dot, lowercase, IDNA.
 * Rejects schemes, userinfo, paths, queries, wildcards, and any explicit port.
 */
export function normalizeHostname(input: string): string | null {
  if (typeof input !== 'string') return null
  const trimmed = input.trim()
  if (trimmed.length === 0 || trimmed.length > 253 || hasControlCharacter(trimmed)) return null
  if (/[/?#@:\\*\s]/u.test(trimmed)) return null
  if (trimmed.endsWith('..') || trimmed.includes('..')) return null
  let value = trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed
  if (value.length === 0 || value.endsWith('.') || value.startsWith('.')) return null
  let ascii: string
  try {
    const url = new URL(`http://${value}`)
    if (url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) return null
    ascii = url.hostname
  } catch {
    return null
  }
  if (ascii.endsWith('.')) ascii = ascii.slice(0, -1)
  ascii = ascii.toLowerCase()
  if (!ascii || ascii.length > 253 || ascii.includes(':') || isIpHostname(ascii)) return null
  const labels = ascii.split('.')
  if (labels.length < 2 || labels.some((label) => label === 'localhost')) return null
  if (!labels.every((label) => HOSTNAME_LABEL.test(label))) return null
  const lastLabel = labels.at(-1)!
  if (/^(?:[0-9]+|0x[0-9a-f]*)$/u.test(lastLabel)) return null
  return ascii
}

type DomainMutationAudit = (
  before: DomainBinding, after: DomainBinding | null, detail: Record<string, unknown>, conditional: boolean,
) => D1PreparedStatement

export class DomainService {
  private readonly db: AppDatabase

  constructor(db: AppDatabase) {
    this.db = db
  }

  private async changeGate(statements: D1PreparedStatement[]): Promise<D1Result[]> {
    const results = await this.db.batch([...statements, bumpGateRevision(this.db)])
    invalidateGateCache(this.db)
    return results
  }

  async list(purpose: DomainKind): Promise<DomainBinding[]> {
    const rows = await this.db.prepare(`${BINDINGS} WHERE b.purpose = ? ORDER BY b.created_at, b.id`)
      .bind(purpose).all<DomainRow>()
    return rows.results.map(toBinding)
  }

  async requireRow(purpose: DomainKind, id: string): Promise<DomainRow> {
    const row = await queryFirst<DomainRow>(this.db.prepare(`${BINDINGS} WHERE b.purpose = ? AND b.id = ?`)
      .bind(purpose, id))
    if (!row) throw apiError(404, 'NOT_FOUND', '域名不存在')
    return row
  }

  async get(purpose: DomainKind, id: string): Promise<DomainBinding> {
    return toBinding(await this.requireRow(purpose, id))
  }

  async create(purpose: DomainKind, input: { hostname: string; note?: string },
    transaction?: (id: string, hostname: string) => D1PreparedStatement[],
  ): Promise<DomainBinding> {
    const hostname = normalizeHostname(input.hostname)
    if (!hostname) throw apiError(400, 'INVALID_HOSTNAME', '域名格式无效')
    const id = `dom_${crypto.randomUUID().replaceAll('-', '')}`
    const now = new Date().toISOString()
    const before = transaction?.(id, hostname) ?? []
    const results = await this.changeGate([
      ...before,
      this.db.prepare(`INSERT INTO domains (id, hostname, verification_method, access_scope, created_at, updated_at)
        VALUES (?, ?, 'unset', 'both', ?, ?) ON CONFLICT(hostname) DO NOTHING`).bind(crypto.randomUUID(), hostname, now, now),
      this.db.prepare(`INSERT INTO domain_bindings (id, domain_id, purpose, note, created_at, updated_at)
        SELECT ?, id, ?, ?, ?, ? FROM domains WHERE hostname = ?
        ${transaction ? '' : 'ON CONFLICT(domain_id, purpose) DO NOTHING'}`).bind(id, purpose, (input.note ?? '').trim(), now, now, hostname),
    ])
    if (!results[before.length + 1].meta.changes) throw apiError(409, 'DOMAIN_EXISTS', '该用途已绑定此域名')
    return this.get(purpose, id)
  }

  async update(purpose: DomainKind, id: string, input: { enabled?: boolean; note?: string; accessScope?: AccessScope },
    guard: D1PreparedStatement[] = [], audit?: DomainMutationAudit) {
    const before = await this.requireRow(purpose, id)
    const accessScope = input.accessScope ?? before.accessScope
    const scopeChanged = accessScope !== before.accessScope
    if (scopeChanged) await this.assertAccessScope(before.domainId, accessScope)
    if (input.enabled === true && before.retiredAt) throw apiError(409, 'DOMAIN_RETIRED', '历史域名不能启用')
    if (input.enabled === true && (before.verificationStatus !== 'verified' || before.verifiedAt === null)) throw notVerified()
    if (input.enabled === true && !scopeAllows(accessScope, purpose)) throw scopeMismatch(purpose)
    if (input.enabled === false && before.isPrimary) throw protectedPrimary()
    if (input.enabled === false && before.enabled === 1 && before.verifiedAt && !before.retiredAt) {
      await this.assertRetainsEnabled(purpose, id)
    }
    const enabled = input.enabled === undefined ? null : Number(input.enabled)
    const now = new Date().toISOString()
    const updatePointer = input.enabled === true && before.enabled === 0 && await hasSiteSettingsTable(this.db)
    const previous = toBinding(before)
    // Freeze primary presence for audited updates so the audit and pointer
    // use exactly the promotion decision made by the write.
    const primary = audit ? await this.getPrimary(purpose) : null
    const promotes = enabled === 1 && before.enabled === 0 && !primary
    const next = {
      ...previous, accessScope, enabled: input.enabled ?? previous.enabled, note: input.note?.trim() ?? previous.note,
      isPrimary: previous.isPrimary || promotes, updatedAt: now > before.updatedAt ? now : before.updatedAt,
    }
    const results = await this.changeGate([
      ...guard,
      ...(scopeChanged ? [
        this.db.prepare(`UPDATE domains SET access_scope = ?, updated_at = ? WHERE id = ? AND retired_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM domain_bindings
            WHERE domain_id = domains.id AND is_primary = 1 AND ? NOT IN ('both', purpose))`)
          .bind(accessScope, now, before.domainId, accessScope),
        this.db.prepare("INSERT INTO system_settings(key,value,updated_at) SELECT 'domain_scope_conflict',NULL,'' WHERE changes()<>1"),
      ] : []),
      this.db.prepare(`UPDATE domain_bindings SET note = COALESCE(?, note), enabled = COALESCE(?, enabled),
        is_primary = CASE WHEN ? = 1 AND enabled = 0 AND NOT EXISTS (
          SELECT 1 FROM domain_bindings AS current WHERE current.purpose = ? AND current.is_primary = 1
        ) THEN 1 ELSE is_primary END, updated_at = ?
        WHERE id = ? AND (? IS NULL OR enabled = ? AND is_primary = ?)
          AND (? IS NULL OR ? = 1 AND EXISTS (
          SELECT 1 FROM domains WHERE domains.id = domain_bindings.domain_id AND verification_status = 'verified' AND verified_at IS NOT NULL
            AND retired_at IS NULL AND (access_scope = 'both' OR access_scope = ?)
        ) OR ? = 0 AND is_primary = 0)
          AND (? = 0 OR updated_at = ? AND
            ((SELECT id FROM domain_bindings WHERE purpose = ? AND is_primary = 1) IS ?))
        RETURNING is_primary AS isPrimary`).bind(input.note?.trim() ?? null, enabled, enabled, purpose,
        now, id, enabled, before.enabled, before.isPrimary, enabled, enabled, purpose, enabled,
        audit ? 1 : 0, before.bindingUpdatedAt, purpose, primary?.id ?? null),
      ...(scopeChanged ? [
        this.db.prepare("INSERT INTO system_settings(key,value,updated_at) SELECT 'domain_scope_conflict',NULL,'' WHERE changes()<>1"),
      ] : []),
      ...(audit ? [audit(previous, next, { autoPrimary: promotes }, !scopeChanged)] : []),
      ...(updatePointer ? [sitePrimaryPointerStatement(this.db, purpose, id, now, !scopeChanged || Boolean(audit))] : []),
    ])
    const result = results[guard.length + (scopeChanged ? 2 : 0)]
    if (!result.results.length) throw conflict()
    const autoPrimary = input.enabled === true && before.enabled === 0
      && (result.results[0] as { isPrimary: number }).isPrimary === 1
    const warning = purpose === 'subscription' && input.enabled === false
      ? 'SUBSCRIPTION_CLIENTS_MAY_NEED_UPDATE' as const
      : undefined
    return { domain: await this.get(purpose, id), autoPrimary, warning }
  }

  async delete(purpose: DomainKind, id: string, context: DeleteContext = {}, guard: D1PreparedStatement[] = [], audit?: DomainMutationAudit): Promise<void> {
    const row = await this.requireRow(purpose, id)
    if (row.isPrimary) throw protectedPrimary()
    if (row.enabled === 1 && row.verifiedAt && !row.retiredAt) await this.assertRetainsEnabled(purpose, id)
    if (context.requestHost && context.requestHost === row.hostname) {
      if (!context.ticket || !context.adminId || !context.sessionKey) {
        throw apiError(409, 'CURRENT_HOST_PROTECTED', '删除当前访问域名前，请通过替代域名重新登录并确认')
      }
      await assertRemovalTicket(context.sessionKey, context.ticket, {
        purpose, id, adminId: context.adminId, targetHost: row.hostname,
      })
    }
    const results = await this.changeGate([
      ...guard,
      this.db.prepare('DELETE FROM domain_bindings WHERE id = ? AND is_primary = 0').bind(id),
      ...(audit ? [audit(toBinding(row), null, {}, true)] : []),
      this.db.prepare(`DELETE FROM domains WHERE id = ?
        AND NOT EXISTS (SELECT 1 FROM domain_bindings WHERE domain_id = domains.id)`).bind(row.domainId),
    ])
    if (!results[guard.length].meta.changes) throw conflict()
  }

  async getPrimary(purpose: DomainKind): Promise<DomainBinding | null> {
    const row = await queryFirst<DomainRow>(this.db.prepare(`${BINDINGS} WHERE b.purpose = ? AND b.is_primary = 1`)
      .bind(purpose))
    return row ? toBinding(row) : null
  }

  async setPrimary(purpose: DomainKind, id: string, guard: D1PreparedStatement[] = [], audit?: DomainMutationAudit): Promise<DomainBinding> {
    const [target, current] = await Promise.all([this.requireRow(purpose, id), this.getPrimary(purpose)])
    if (target.retiredAt) throw apiError(409, 'DOMAIN_RETIRED', '历史域名不能设为主域名')
    if (target.verificationStatus !== 'verified' || target.verifiedAt === null) throw notVerified()
    if (!scopeAllows(target.accessScope, purpose)) throw scopeMismatch(purpose)
    if (!target.enabled) throw apiError(409, 'DOMAIN_DISABLED', '请先启用域名')
    if (current?.id === id) {
      if (guard.length || audit) await this.db.batch([
        ...guard, ...(audit ? [audit(toBinding(target), toBinding(target), { previousPrimary: current }, false)] : []),
      ])
      return toBinding(target)
    }
    const now = new Date().toISOString()
    // Legacy primary writes update site_settings in the same batch. The old
    // system_settings primary_* keys are left unchanged.
    const statements = [
      this.db.prepare(`UPDATE domain_bindings SET is_primary = 0, updated_at = ?
        WHERE id = ? AND is_primary = 1 AND EXISTS (
          SELECT 1 FROM domain_bindings b JOIN domains d ON d.id = b.domain_id
          WHERE b.id = ? AND b.enabled = 1 AND d.verification_status = 'verified' AND d.verified_at IS NOT NULL
            AND d.retired_at IS NULL AND (d.access_scope = 'both' OR d.access_scope = ?)
        )`).bind(now, current?.id ?? null, id, purpose),
      this.db.prepare(`UPDATE domain_bindings SET is_primary = 1, updated_at = ?
        WHERE id = ? AND enabled = 1 AND (? IS NULL OR changes() = 1)
          AND NOT EXISTS (SELECT 1 FROM domain_bindings WHERE purpose = ? AND is_primary = 1)
          AND EXISTS (SELECT 1 FROM domains WHERE domains.id = domain_bindings.domain_id
            AND verification_status = 'verified' AND verified_at IS NOT NULL AND retired_at IS NULL
            AND (access_scope = 'both' OR access_scope = ?))`).bind(now, id, current?.id ?? null, purpose, purpose),
    ]
    if (audit) statements.push(audit(toBinding(target), {
      ...toBinding(target), isPrimary: true, updatedAt: now > target.updatedAt ? now : target.updatedAt,
    }, { previousPrimary: current }, true))
    if (await hasSiteSettingsTable(this.db)) statements.push(sitePrimaryPointerStatement(this.db, purpose, id, now, true))
    const results = await this.changeGate([...guard, ...statements])
    if (!results[guard.length + 1]?.meta.changes) throw conflict()
    return this.get(purpose, id)
  }

  async resolveAccess(hostname: string, purpose: DomainKind): Promise<{ allowed: boolean; reason: string }> {
    const state = await getGateState(this.db)
    if (!state) return { allowed: true, reason: 'RESTRICTION_OFF' }
    const allowed = state[purpose].has(hostname.toLowerCase())
    return { allowed, reason: allowed ? 'DOMAIN_ALLOWED' : 'DOMAIN_NOT_ALLOWED' }
  }

  async getOrigin(purpose: DomainKind): Promise<string | null> {
    return configuredOrigin(this.db, purpose)
  }

  async buildPanelUrl(path: string): Promise<string | null> {
    return new SiteUrlService(this.db).panelUrl(path)
  }

  async buildSubscriptionUrl(token: string, platform = 'auto'): Promise<string | null> {
    return new SiteUrlService(this.db).subscriptionUrl(subscriptionPath(token, platform))
  }

  async buildUnifiedSubscriptionUrl(token: string): Promise<string | null> {
    return new SiteUrlService(this.db).subscriptionUrl(`/s/${token}`)
  }

  async buildSubscriptionLinks(token: string): Promise<Record<string, string> | null> {
    const origin = await this.getOrigin('subscription')
    if (!origin) return null
    return subscriptionLinks(origin, token, await listPlatformSettings(this.db))
  }

  async setAccessScope(purpose: DomainKind, id: string, scope: AccessScope): Promise<DomainBinding> {
    const row = await this.requireRow(purpose, id)
    if (scope !== 'both' && scope !== 'panel' && scope !== 'subscription') {
      throw apiError(400, 'INVALID_SCOPE', '域名访问范围无效')
    }
    if (scope === row.accessScope) return toBinding(row)
    await this.assertAccessScope(row.domainId, scope)
    const now = new Date().toISOString()
    const [result] = await this.changeGate([
      this.db.prepare(`UPDATE domains SET access_scope = ?, updated_at = ? WHERE id = ? AND retired_at IS NULL`)
        .bind(scope, now, row.domainId),
    ])
    if (!result.meta.changes) throw conflict()
    return this.get(purpose, id)
  }

  private async assertAccessScope(domainId: string, scope: AccessScope) {
    const rows = await this.db.prepare(`${BINDINGS} WHERE b.domain_id = ? AND b.is_primary = 1`).bind(domainId).all<DomainRow>()
    for (const row of rows.results) {
      if (!scopeAllows(scope, row.purpose)) throw scopeMismatch(row.purpose)
    }
  }

async retire(purpose: DomainKind, id: string, guard: D1PreparedStatement[] = [], expected?: string): Promise<DomainBinding> {
    const row = await this.requireRow(purpose, id)
    const siblings = await this.db.prepare(`${BINDINGS} WHERE b.domain_id = ?`).bind(row.domainId).all<DomainRow>()
    for (const sibling of siblings.results) {
      if (sibling.isPrimary) throw protectedPrimary()
      if (sibling.enabled === 1 && sibling.verifiedAt && !sibling.retiredAt) await this.assertRetainsEnabled(sibling.purpose, sibling.id)
    }
    const now = new Date().toISOString()
    await this.changeGate([
      ...guard,
      ...(expected === undefined ? [] : [requireInBatch(this.db, `EXISTS (
        SELECT 1 FROM domain_bindings b JOIN domains d ON d.id=b.domain_id
        WHERE b.id=? AND b.purpose=? AND MAX(b.updated_at, d.updated_at)=?
      )`, id, purpose, expected)]),
      this.db.prepare(`UPDATE domains SET retired_at = COALESCE(retired_at, ?), updated_at = ? WHERE id = ?`).bind(now, now, row.domainId),
      this.db.prepare(`UPDATE domain_bindings SET enabled = 0, updated_at = ? WHERE domain_id = ? AND is_primary = 0`).bind(now, row.domainId),
    ])
    return this.get(purpose, id)
  }

  async check(purpose: DomainKind, id: string, resolve: (hostname: string) => Promise<string[]>): Promise<DomainBinding> {
    const row = await this.requireRow(purpose, id)
    let result = 'CHECK_UNAVAILABLE'
    try {
      const decision = assessResolution(await resolve(row.hostname))
      result = decision.ok ? 'DNS_PUBLIC' : decision.reason
    } catch (error) {
      if (error instanceof Error && error.name === 'ProbeBusyError') throw apiError(429, 'CHECK_BUSY', '域名检测过于频繁，请稍后再试')
      result = 'CHECK_UNAVAILABLE'
    }
    const now = new Date().toISOString()
    await this.db.prepare(`UPDATE domains SET last_checked_at = ?, last_check_result = ?, updated_at = ? WHERE id = ?`)
      .bind(now, result, now, row.domainId).run()
    const after = await this.get(purpose, id)
    if (after.enabled !== (row.enabled === 1) || after.verificationStatus !== row.verificationStatus) {
      throw new Error('Health check changed domain access')
    }
    return after
  }

  async issueRemovalTicket(sessionKey: string, adminId: string, purpose: DomainKind, id: string, requestHost: string) {
    const row = await this.requireRow(purpose, id)
    if (row.isPrimary) throw protectedPrimary()
    if (requestHost === row.hostname) throw apiError(409, 'USE_REPLACEMENT_HOST', '请先通过替代域名重新登录后再确认删除')
    const allowed = await this.db.prepare(`SELECT d.hostname FROM domain_bindings b JOIN domains d ON d.id = b.domain_id
      WHERE b.purpose = 'panel' AND b.enabled = 1 AND d.hostname = ? AND d.verified_at IS NOT NULL AND d.retired_at IS NULL
        AND d.access_scope IN ('panel', 'both')`).bind(requestHost).first<{ hostname: string }>()
    if (!allowed) throw apiError(409, 'REPLACEMENT_UNAVAILABLE', '替代域名必须是已启用且已验证的面板域名')
    const expiresAt = new Date(Date.now() + TICKET_MS).toISOString()
    const payload = ['v1', purpose, id, adminId, requestHost, expiresAt].join('\n')
    const signature = await signHmac(payload, sessionKey)
    const ticket = `${toBase64Url(encoder.encode(payload))}.${signature}`
    return { ticket, expiresAt }
  }

  async configure(actorId: string, input: DomainConfiguration, guard: D1PreparedStatement[] = []): Promise<DomainConfigurationResult> {
    const unique = [...new Set(input.enabledIds)]
    if (unique.length === 0 || unique.length > 50) throw apiError(400, 'VALIDATION_FAILED', '启用域名列表无效')
    if (!unique.includes(input.primaryDomainId) || !unique.includes(input.subscriptionDomainId)) {
      throw apiError(400, 'VALIDATION_FAILED', '主域名和订阅域名必须处于启用列表中')
    }
    const settings = await queryFirst<{ version: number }>(this.db.prepare(
      "SELECT version FROM site_settings WHERE id = 'default'",
    ))
    if (!settings) throw apiError(409, 'SITE_SETTINGS_MISSING', '站点配置尚未迁移')
    if (settings.version !== input.version) throw conflict()
    const rows = await this.db.prepare(BINDINGS).all<DomainRow>()
    const byId = new Map(rows.results.map((row) => [row.id, row]))
    for (const id of unique) {
      const row = byId.get(id)
      if (!row || row.retiredAt || row.verificationStatus !== 'verified' || !row.verifiedAt || !scopeAllows(row.accessScope, row.purpose)) {
        throw notVerified()
      }
    }
    const primary = byId.get(input.primaryDomainId)!
    const subscription = byId.get(input.subscriptionDomainId)!
    if (primary.purpose !== 'panel') throw scopeMismatch('panel')
    if (subscription.purpose !== 'subscription') throw scopeMismatch('subscription')
    const warnings = rows.results
      .filter((row) => row.purpose === 'subscription' && row.enabled === 1 && !unique.includes(row.id))
      .map(() => 'SUBSCRIPTION_CLIENTS_MAY_NEED_UPDATE')
    const now = new Date().toISOString()
    const keep = unique.map(() => '?').join(', ')
    const statements = [
      this.db.prepare(`UPDATE domain_bindings SET is_primary = 0, updated_at = ?
        WHERE is_primary = 1 AND (SELECT version FROM site_settings WHERE id = 'default') = ?`).bind(now, input.version),
      this.db.prepare(`UPDATE domain_bindings SET enabled = 0, updated_at = ?
        WHERE enabled = 1 AND id NOT IN (${keep})
          AND (SELECT version FROM site_settings WHERE id = 'default') = ?`).bind(now, ...unique, input.version),
      this.db.prepare(`UPDATE domain_bindings SET enabled = 1, updated_at = ?
        WHERE id IN (${keep})
          AND EXISTS (
            SELECT 1 FROM domains d WHERE d.id = domain_bindings.domain_id
              AND d.verification_status = 'verified' AND d.verified_at IS NOT NULL AND d.retired_at IS NULL
              AND (
                (domain_bindings.purpose = 'panel' AND d.access_scope IN ('panel', 'both'))
                OR (domain_bindings.purpose = 'subscription' AND d.access_scope IN ('subscription', 'both'))
              )
          )
          AND (SELECT version FROM site_settings WHERE id = 'default') = ?`).bind(now, ...unique, input.version),
      this.db.prepare(`UPDATE domain_bindings SET is_primary = 1, updated_at = ?
        WHERE id = ? AND purpose = 'panel' AND enabled = 1
          AND (SELECT version FROM site_settings WHERE id = 'default') = ?`).bind(now, input.primaryDomainId, input.version),
      this.db.prepare(`UPDATE domain_bindings SET is_primary = 1, updated_at = ?
        WHERE id = ? AND purpose = 'subscription' AND enabled = 1
          AND (SELECT version FROM site_settings WHERE id = 'default') = ?`).bind(now, input.subscriptionDomainId, input.version),
      this.db.prepare(`UPDATE site_settings SET primary_domain_id = ?, subscription_domain_id = ?,
          version = version + 1, updated_by = ?, updated_at = ?
        WHERE id = 'default' AND version = ?
          AND EXISTS (SELECT 1 FROM domain_bindings WHERE id = ? AND purpose = 'panel' AND is_primary = 1 AND enabled = 1)
          AND EXISTS (SELECT 1 FROM domain_bindings WHERE id = ? AND purpose = 'subscription' AND is_primary = 1 AND enabled = 1)`)
        .bind(input.primaryDomainId, input.subscriptionDomainId, actorId, now, input.version, input.primaryDomainId, input.subscriptionDomainId),
    ]
    statements.push(requireInBatch(this.db, 'changes() = 1'), bumpGateRevision(this.db))
    try {
      await this.db.batch([...guard, ...statements])
    } catch (error) {
      if (!guard.length && planBatchAborted(error)) throw conflict()
      throw error
    }
    invalidateGateCache(this.db)
    const [panel, subscriptionRows] = await Promise.all([this.list('panel'), this.list('subscription')])
    const version = await queryFirst<{ version: number }>(this.db.prepare("SELECT version FROM site_settings WHERE id = 'default'"))
    return {
      panel,
      subscription: subscriptionRows,
      primaryPanelDomainId: input.primaryDomainId,
      primarySubscriptionDomainId: input.subscriptionDomainId,
      version: version?.version ?? input.version + 1,
      warnings: [...new Set(warnings)],
    }
  }

  private async assertRetainsEnabled(purpose: DomainKind, excludingId: string): Promise<void> {
    const row = await this.db.prepare(`SELECT COUNT(*) AS total FROM domain_bindings b
      JOIN domains d ON d.id = b.domain_id
      WHERE b.purpose = ? AND b.id != ? AND b.enabled = 1 AND d.verified_at IS NOT NULL AND d.retired_at IS NULL
        AND (d.access_scope = 'both' OR d.access_scope = ?)`).bind(purpose, excludingId, purpose).first<{ total: number }>()
    if (!row || row.total < 1) throw lastDomain(purpose)
  }
}

export type DeleteContext = {
  requestHost?: string
  ticket?: string
  adminId?: string
  sessionKey?: string
}

export type DomainConfiguration = {
  version: number
  enabledIds: string[]
  primaryDomainId: string
  subscriptionDomainId: string
}

export type DomainConfigurationResult = {
  panel: DomainBinding[]
  subscription: DomainBinding[]
  primaryPanelDomainId: string
  primarySubscriptionDomainId: string
  version: number
  warnings: string[]
}

function scopeAllows(scope: AccessScope, purpose: DomainKind): boolean {
  return scope === 'both' || scope === purpose
}

function scopeMismatch(purpose: DomainKind) {
  return apiError(409, 'SCOPE_MISMATCH', purpose === 'panel' ? '主域名必须允许面板访问' : '订阅域名必须允许订阅访问')
}

async function assertRemovalTicket(sessionKey: string, ticket: string, expected: {
  purpose: DomainKind
  id: string
  adminId: string
  targetHost: string
}): Promise<void> {
  const invalid = () => apiError(403, 'REMOVAL_TICKET_INVALID', '删除确认无效')
  try {
    const [encoded, signature, extra] = ticket.split('.')
    if (!encoded || !signature || extra) throw invalid()
    const payload = decoder.decode(fromBase64Url(encoded))
    if (!(await verifyHmac(payload, signature, sessionKey))) throw invalid()
    const [version, purpose, id, adminId, host, expiresAt] = payload.split('\n')
    if (version !== 'v1' || purpose !== expected.purpose || id !== expected.id || adminId !== expected.adminId) {
      throw invalid()
    }
    if (!host || host === expected.targetHost || !expiresAt || expiresAt <= new Date().toISOString()) throw invalid()
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw invalid()
  }
}

const RESTRICTION_KEY = 'domain_restriction_enabled'
const GATE_REVISION_KEY = 'domain_gate_revision'

export function bumpGateRevision(db: AppDatabase): D1PreparedStatement {
  return db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(GATE_REVISION_KEY, JSON.stringify(crypto.randomUUID()), new Date().toISOString())
}

export async function getDomainRestrictionEnabled(db: AppDatabase): Promise<boolean> {
  const raw = await getSetting(db, RESTRICTION_KEY)
  return decodeRestriction(raw)
}

function decodeRestriction(raw: string | null): boolean {
  if (raw === null) return false
  const value = decodeSettingJson(raw)
  if (typeof value !== 'boolean') throw new Error('Setting value is corrupt')
  return value
}

export async function putDomainRestrictionEnabled(db: AppDatabase, enabled: boolean, before: D1PreparedStatement[] = []): Promise<void> {
  await putSetting(db, RESTRICTION_KEY, enabled, new Date().toISOString(), before)
  invalidateGateCache(db)
}

type GateHosts = Record<DomainKind, Set<string>>
const gateCache = new WeakMap<AppDatabase, { revision: string | null; expiresAt: number; state: Promise<GateHosts> }>()

export function invalidateGateCache(db: AppDatabase): void {
  gateCache.delete(db)
}

async function getGateState(db: AppDatabase): Promise<GateHosts | null> {
  // Read the revision on every request so a mutation in another isolate invalidates the host sets.
  const settings = await db.prepare('SELECT key, value FROM system_settings WHERE key IN (?, ?)')
    .bind(RESTRICTION_KEY, GATE_REVISION_KEY).all<{ key: string; value: string }>().catch((error: unknown) => {
      // A database awaiting its initial migration has no restriction setting.
      if (error instanceof Error && /no such table: (?:main\.)?system_settings\b/i.test(error.message)) return null
      throw error
    })
  if (!settings || !decodeRestriction(settings.results.find(setting => setting.key === RESTRICTION_KEY)?.value ?? null)) {
    invalidateGateCache(db)
    return null
  }
  const { results } = settings
  const revision = results.find(setting => setting.key === GATE_REVISION_KEY)?.value ?? null
  const now = Date.now()
  const cached = gateCache.get(db)
  if (cached && cached.revision === revision && cached.expiresAt > now) return cached.state
  const state = loadGateState(db).catch((error: unknown) => {
    if (gateCache.get(db)?.state === state) invalidateGateCache(db)
    throw error
  })
  gateCache.set(db, { revision, expiresAt: now + 15_000, state })
  return state
}

async function loadGateState(db: AppDatabase): Promise<GateHosts> {
  const rows = await db.prepare(`SELECT b.purpose, d.hostname, d.access_scope AS accessScope
    FROM domain_bindings b JOIN domains d ON d.id = b.domain_id
    WHERE b.enabled = 1 AND d.verified_at IS NOT NULL AND d.retired_at IS NULL`)
    .all<{ purpose: DomainKind; hostname: string; accessScope: AccessScope }>()
  const hosts: GateHosts = { panel: new Set(), subscription: new Set() }
  for (const { purpose, hostname, accessScope } of rows.results) {
    if (accessScope === 'both' || accessScope === purpose) hosts[purpose].add(hostname)
  }
  return hosts
}
