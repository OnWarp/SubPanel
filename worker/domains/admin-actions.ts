import { domainPatch, proofSchema } from './admin-schemas.js'
import { readPlatformSettings, updatePlatformSettings } from './service.js'
import { z } from 'zod'
import { auditStatement } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { readCryptoMaterial, signHmac } from '../platform/crypto.js'
import { requireInBatch } from '../plans/service.js'
import { applyDomainApproval, domainApproval, domainApprovalPermissions } from './admin-approval.js'
import { issueDomainChallenge, verifyDomain, type ChallengeMethod, type VerifyDomainOptions } from './verification.js'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { activePlanGuard, planAudit, requireGlobalScope, runIdempotent } from '../plans/admin-runtime.js'
import { DomainService, getDomainRestrictionEnabled, type AccessScope, type DeleteContext, type DomainBinding } from './domain-service.js'

const purpose = z.enum(['panel', 'subscription'])
const health = z.enum(['pending', 'verified', 'failed'])
const binding = z.strictObject({
  id: z.string(),
  hostname: z.string(),
  purpose,
  note: z.string(),
  enabled: z.boolean(),
  isPrimary: z.boolean(),
  health,
  verificationStatus: health,
  verifiedAt: z.string().nullable(),
  lastCheckAt: z.string().nullable(),
  lastCheckError: z.string().nullable(),
  lastCheckResult: z.string().nullable(),
  accessScope: z.enum(['panel', 'subscription', 'both']),
  verificationMethod: z.string(),
  retiredAt: z.string().nullable(),
  status: z.enum(['pending', 'verified', 'failed', 'retired']),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export const domainsList = defineAdminAction({
  id: 'system_domains_list', title: '列出域名绑定',
  description: '读取面板和订阅域名的绑定及验证状态，可按用途筛选',
  permission: 'domains.read', risk: 'read', retry: 'safe',
  input: z.strictObject({ purpose: purpose.optional() }),
  output: z.strictObject({
    domains: z.array(binding).optional(),
    panel: z.array(binding).optional(),
    subscription: z.array(binding).optional(),
    primaryPanelDomainId: z.string().nullable().optional(),
    primarySubscriptionDomainId: z.string().nullable().optional(),
    restrictionEnabled: z.boolean().optional(),
  }),
  async handler(context, { purpose }) {
    requireGlobalScope(context.userScope)
    const db = context.env.DB
    const service = new DomainService(db)
    if (purpose) return { domains: await service.list(purpose) }
    const [panel, subscription, restrictionEnabled] = await Promise.all([
      service.list('panel'), service.list('subscription'), getDomainRestrictionEnabled(db),
    ])
    return {
      panel, subscription, restrictionEnabled,
      primaryPanelDomainId: panel.find(domain => domain.isPrimary)?.id ?? null,
      primarySubscriptionDomainId: subscription.find(domain => domain.isPrimary)?.id ?? null,
    }
  },
})

const target = z.strictObject({ purpose, id: z.string().regex(/^dom_[A-Za-z0-9_-]+$/u) })
const note = z.string().max(200).optional()
const key = z.string().min(1).max(128)
const approvalIdInput = z.uuid().optional()
const previewFields = {
  state: z.literal('approval_required').optional(), approvalId: z.uuid().optional(),
  approvalUrl: z.string().optional(), expiresAt: z.number().optional(), targets: z.array(target).optional(),
}

function auditDomain(context: ActionContext, action: string, before: DomainBinding | null, after: DomainBinding | null,
  detail: Record<string, unknown> = {}, conditional = false) {
  const domain = after ?? before!
  return auditStatement(context.env.DB, context.principal.id, 'domain.' + action, 'domain_binding', domain.id, {
    purpose: domain.purpose, hostname: domain.hostname, before, after, ...detail, ...planAudit(context),
  }, undefined, conditional)
}

const domainResult = z.strictObject({ domain: binding })
export const domainsCreate = defineAdminAction({
  id: 'system_domains_create', title: '添加域名', description: '添加待验证的域名绑定，支持幂等重试',
  permission: 'domains.create', risk: 'write', retry: 'idempotency_key',
  input: z.strictObject({ purpose, hostname: z.string(), note, key }), output: domainResult,
  async handler(context, { key, ...params }) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    const service = new DomainService(db)
    try {
      return await runIdempotent(context, 'system_domains_create', key, params, domainResult, async insert => {
        const domain = await service.create(params.purpose, params, (id, hostname) => [
          ...activePlanGuard(context), ...insert({ pending: true, planId: id }),
          auditStatement(db, context.principal.id, 'domain.create', 'domain_binding', id,
            { purpose: params.purpose, hostname, ...planAudit(context) }),
        ])
        return { domain }
      }, async claim => ({ domain: await service.get(params.purpose, claim.planId!) }))
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed: domain_bindings.domain_id, domain_bindings.purpose')) {
        throw apiError(409, 'DOMAIN_EXISTS', '该用途已绑定此域名')
      }
      throw error
    }
  },
})

export const domainsUpdate = defineAdminAction({
  id: 'system_domains_update', title: '修改域名绑定', description: '修改备注、启用或停用域名，首次启用会成为主域时需要审批',
  permission: domainApprovalPermissions.system_domains_update, risk: 'high', retry: 'approval',
  input: target.extend({ ...domainPatch.shape, approvalId: approvalIdInput }),
  output: z.strictObject({
    domain: binding.optional(), autoPrimary: z.boolean().optional(),
    warning: z.literal('SUBSCRIPTION_CLIENTS_MAY_NEED_UPDATE').optional(), ...previewFields,
  }),
  async handler(context, { purpose, id, approvalId, ...patch }) {
    requireGlobalScope(context.userScope)
    const service = new DomainService(context.env.DB)
    const { accessScope } = (context.webInput ?? {}) as { accessScope?: AccessScope }
    if (patch.note === undefined && patch.enabled === undefined && accessScope === undefined) {
      throw apiError(400, 'VALIDATION_FAILED', '操作参数无效')
    }
    let guard = activePlanGuard(context)
    if (context.grantId && (patch.enabled === true || approvalId)) {
      const currentPrimary = await service.getPrimary(purpose)
      if (approvalId || !currentPrimary) {
        const approval = await domainApproval(context, 'system_domains_update', { purpose, id, ...patch }, [{ purpose, id }], approvalId)
        if (approval.preview) return approval.preview
        guard = approval.statements
      } else if (currentPrimary) {
        guard.push(requireInBatch(context.env.DB,
          'EXISTS (SELECT 1 FROM domain_bindings WHERE purpose=? AND is_primary=1)', purpose))
      }
    }
    return applyDomainApproval(() => service.update(purpose, id, { ...patch, accessScope }, guard,
      (before, after, detail, conditional) => auditDomain(context, 'update', before, after, detail, conditional)))
  },
})

export const domainsDelete = defineAdminAction({
  id: 'system_domains_delete', title: '删除域名绑定', description: '永久删除非主域绑定，委托需在面板确认',
  permission: domainApprovalPermissions.system_domains_delete, risk: 'high', retry: 'approval',
  input: target.extend({ approvalId: approvalIdInput }),
  output: z.strictObject({ ok: z.literal(true).optional(), ...previewFields }),
  async handler(context, { purpose, id, approvalId }) {
    requireGlobalScope(context.userScope)
    const service = new DomainService(context.env.DB)
    const before = await service.get(purpose, id)
    if (before.isPrimary) throw apiError(409, 'PRIMARY_PROTECTED', '请先指定新的主域名')
    let guard: D1PreparedStatement[] = []
    if (context.grantId) {
      const approval = await domainApproval(context, 'system_domains_delete', { purpose, id }, [{ purpose, id }], approvalId)
      if (approval.preview) return approval.preview
      guard = approval.statements
    }
    await applyDomainApproval(() => service.delete(purpose, id, context.webInput as DeleteContext | undefined, guard,
      (before, after, detail, conditional) => auditDomain(context, 'delete', before, after, detail, conditional)))
    return { ok: true as const }
  },
})

export const domainsPrimary = defineAdminAction({
  id: 'system_domains_primary_create', title: '切换主域名', description: '变更一个用途的主域名，委托需在面板确认',
  permission: domainApprovalPermissions.system_domains_primary_create, risk: 'high', retry: 'approval',
  input: target.extend({ approvalId: approvalIdInput }),
  output: z.strictObject({ domain: binding.optional(), refreshList: z.literal(true).optional(), ...previewFields }),
  async handler(context, { purpose, id, approvalId }) {
    requireGlobalScope(context.userScope)
    const service = new DomainService(context.env.DB)
    const before = await service.get(purpose, id)
    if (before.verificationStatus !== 'verified' || before.verifiedAt === null) throw apiError(409, 'NOT_VERIFIED', '域名须先通过验证')
    if (!before.enabled) throw apiError(409, 'DOMAIN_DISABLED', '请先启用域名')
    let guard: D1PreparedStatement[] = []
    if (context.grantId) {
      const approval = await domainApproval(context, 'system_domains_primary_create', { purpose, id }, [{ purpose, id }], approvalId)
      if (approval.preview) return approval.preview
      guard = approval.statements
    }
    const domain = await applyDomainApproval(() => service.setPrimary(purpose, id, guard,
      (before, after, detail, conditional) => auditDomain(context, 'primary', before, after, detail, conditional)))
    return { domain, refreshList: true as const }
  },
})

const challengeSummary = z.strictObject({ challengeId: z.uuid(), expiresAt: z.iso.datetime() })

export const domainsChallenge = defineAdminAction({
  id: 'system_domains_challenge_create', title: '签发域名验证挑战',
  description: '签发两分钟挑战，用返回的 nonce 请求该绑定域名的公开验证探针',
  permission: 'domains.verify', risk: 'write', retry: 'idempotency_key', input: target.extend({ key }),
  output: z.strictObject({ challenge: challengeSummary.extend({
    nonce: z.string(), method: z.enum(['http', 'dns_txt', 'platform']).optional(),
    recordName: z.string().optional(), recordValue: z.string().optional(),
  }) }),
  async handler(context, { purpose, id, key }) {
    requireGlobalScope(context.userScope)
    const { DB: db, DATA } = context.env
    const before = await new DomainService(db).get(purpose, id)
    if (!context.grantId) {
      const challenge = await issueDomainChallenge(db, purpose, id, context.webInput as ChallengeMethod | undefined, [], {
        statements: summary => [auditDomain(context, 'challenge', before, before, summary)],
      })
      return { challenge }
    }
    const { sessionKey } = await readCryptoMaterial(DATA, context.env)
    const nonceFor = (challengeId: string) => signHmac('domain-challenge:' + challengeId, sessionKey)
    const result = await runIdempotent(context, 'system_domains_challenge_create', key, { purpose, id }, challengeSummary, async insert => {
      const challengeId = crypto.randomUUID()
      const nonce = await nonceFor(challengeId)
      const result = await issueDomainChallenge(db, purpose, id, 'http', activePlanGuard(context), {
        id: challengeId, nonce,
        statements: summary => [...insert(summary), auditStatement(db, context.principal.id, 'domain.challenge', 'domain_binding', id,
          { ...summary, purpose, hostname: before.hostname, ...planAudit(context) })],
      })
      return { challengeId: result.challengeId, expiresAt: result.expiresAt }
    })
    return { challenge: { ...result, nonce: await nonceFor(result.challengeId) } }
  },
})

export const domainsVerify = defineAdminAction({
  id: 'system_domains_verify_create', title: '验证域名所有权',
  description: '提交该域名公开探针签名，或报告探针失败。操作不向外发起网络请求。',
  permission: 'domains.verify', risk: 'write', retry: 'safe',
  input: target.extend({ proof: proofSchema.optional(), challengeId: z.string().optional(), reason: z.literal('PROBE_FAILED').optional() }),
  output: domainResult,
  async handler(context, { purpose, id, ...input }) {
    requireGlobalScope(context.userScope)
    const before = await new DomainService(context.env.DB).get(purpose, id)
    const { domain, failure } = await verifyDomain(context.env, purpose, id, input,
      context.webInput as VerifyDomainOptions | undefined, activePlanGuard(context),
      (after, conditional) => auditDomain(context, 'verify', before, after, {}, conditional))
    if (failure) throw apiError(422, 'VERIFY_FAILED', '域名验证失败', { reason: failure })
    return { domain }
  },
})

const platformList = z.strictObject({
  platforms: z.array(z.strictObject({
    platform: z.string(), displayName: z.string(), enabled: z.boolean(),
    sortOrder: z.number().int().nonnegative(), renderer: z.string(),
  })),
})

const platformRevision = z.number().int().nonnegative()
const platformResult = platformList.extend({ revision: platformRevision })

export const platformsList = defineAdminAction({
  id: 'system_subscription_platforms_list', title: '查看订阅平台', description: '读取订阅平台键、显示名称、渲染格式和可见性',
  permission: 'content.subscription_platforms.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: platformResult,
  async handler(context) {
    requireGlobalScope(context.userScope)
    return readPlatformSettings(context.env.DB)
  },
})

export const platformsUpdate = defineAdminAction({
  id: 'system_subscription_platforms_update', title: '更新订阅平台',
  description: '以提交的列表替换订阅平台。省略旧键将移除对应平台及其专用订阅地址',
  permission: 'content.subscription_platforms.write', risk: 'write', retry: 'safe',
  input: platformList.extend({ expectedRevision: platformRevision }), output: platformResult,
  async handler(context, { platforms, expectedRevision }) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    return updatePlatformSettings(db, platforms, expectedRevision, new Date().toISOString(), [
      ...activePlanGuard(context),
      auditStatement(db, context.principal.id, 'put.system.subscription-platforms', 'system', null,
        { count: platforms.length, expectedRevision, ...planAudit(context) }),
    ])
  },
})
