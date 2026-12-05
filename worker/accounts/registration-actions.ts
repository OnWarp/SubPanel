import { consumeInvitePurge, invitePurgeActionId, invitePurgePermission, previewInvitePurge } from './invite-approval.js'
import { apiError } from '../platform/api-error.js'
import { planBatchAborted } from '../plans/service.js'
import { z } from 'zod'
import { auditStatement } from '../admin/audit.js'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { getRegistrationMode, putRegistrationMode, registrationModeSchema } from '../db/settings-repository.js'
import { DomainService, getDomainRestrictionEnabled, putDomainRestrictionEnabled } from '../domains/domain-service.js'
import { activeGrant, activePlanGuard, approvalAddress, planAudit, requireGlobalScope, runIdempotent } from '../plans/admin-runtime.js'
import { encryptText, readCryptoMaterial } from '../platform/crypto.js'
import { createInviteCodes, deleteUnusedInviteCode, disableInviteCode, importLegacyInvites, listInviteCodes } from './invite-codes.js'
import { addEmailDomain, listEmailDomains, removeEmailDomain } from './registration.js'

const empty = z.strictObject({})
const ok = z.strictObject({ ok: z.literal(true) })
const mode = z.strictObject({ mode: registrationModeSchema })
const restriction = z.strictObject({ enabled: z.boolean() })
const domain = z.strictObject({ domain: z.string().trim().min(1).max(253) })
const inviteId = z.strictObject({ id: z.string().min(1) })
const key = z.string().min(1).max(128)
const inviteType = z.enum(['multi', 'single'])
const inviteSummary = z.strictObject({
  id: z.string(),
  type: inviteType,
  maxUses: z.number().nullable(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
})
const listedInvite = inviteSummary.extend({
  prefix: z.string(),
  usedCount: z.number(),
  remaining: z.number().nullable(),
  disabled: z.boolean(),
  createdBy: z.string().nullable(),
})
const issuance = z.strictObject({
  invitations: z.array(inviteSummary),
  deliveryId: z.string(),
  deliveryUrl: z.string(),
})

export const invitationInput = z.object({
  type: z.enum(['multi', 'batch']),
  maxUses: z.number().int().positive().max(100_000).nullable().optional(),
  expiresAt: z.iso.datetime().nullable().optional(),
  count: z.number().int().positive().max(200).optional(),
}).refine(input => input.type !== 'batch' || input.count !== undefined, {
  message: 'count is required for batch invitations',
  path: ['count'],
})

export const emailDomainInput = z.object(domain.shape)

function audit(context: ActionContext, action: string, target: string | null, detail = {}, conditional = false) {
  return auditStatement(context.env.DB, context.principal.id, action, 'registration', target,
    { ...planAudit(context), ...detail }, new Date().toISOString(), conditional)
}

async function listInvitations(context: ActionContext) {
  requireGlobalScope(context.userScope)
  await importLegacyInvites(context.env)
  const invitations = await listInviteCodes(context.env.DB)
  return invitations.map(invite => ({ ...invite, prefix: context.grantId ? '••••••••' : invite.prefix }))
}

async function issueInvitations(context: ActionContext, action: string, requestKey: string,
  params: z.infer<typeof invitationInput> | null) {
  requireGlobalScope(context.userScope)
  const { env, grantId, grantRevision, principal } = context
  const { DB: db } = env
  return runIdempotent(context, action, requestKey, params, issuance, async insert => {
    const now = new Date()
    const grant = grantId ? await activeGrant(db, grantId, grantRevision) : null
    const id = crypto.randomUUID()
    const input = params ?? { type: 'batch' as const, count: 1, expiresAt: new Date(+now + 86_400_000).toISOString() }
    let issued!: z.infer<typeof issuance>
    let delivery: unknown
    await createInviteCodes(db, principal.id, input, now, async codes => {
      const service = new DomainService(db)
      const invitations = await Promise.all(codes.map(async code => ({
        ...code,
        link: await service.buildPanelUrl('/invite/' + code.code),
      })))
      delivery = { kind: 'invitations', codes: invitations }
      issued = {
        invitations: codes.map(({ id, type, maxUses, expiresAt, createdAt }) => ({ id, type, maxUses, expiresAt, createdAt })),
        deliveryId: grant ? id : '',
        deliveryUrl: grant ? approvalAddress(grant.resource, id, 'delivery') : '',
      }
      const statements = [audit(context, action, codes.length === 1 ? codes[0].id : null,
        { count: codes.length, ...(grant ? { deliveryId: id } : {}) })]
      if (grant) {
        const material = await readCryptoMaterial(env.DATA)
        const encrypted = await encryptText(JSON.stringify(delivery), material.encryptionKey)
        statements.unshift(...activePlanGuard(context), ...insert(issued),
          db.prepare(`INSERT INTO mcp_sensitive_deliveries (id, grant_id, action_id, payload, expires_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?)`).bind(id, grantId, action, JSON.stringify({ encrypted }), +now + 600_000, +now))
      }
      return statements
    })
    context.capture?.(delivery)
    return issued
  })
}

async function disableInvitation(context: ActionContext, id: string, action: string) {
  requireGlobalScope(context.userScope)
  await importLegacyInvites(context.env)
  await disableInviteCode(context.env.DB, id, activePlanGuard(context), audit(context, action, id, {}, true))
  return { ok: true as const }
}

export const invitationsList = defineAdminAction({
  id: 'invitations_list', title: '列出邀请码', description: '列出邀请码的使用次数、有效期和状态',
  permission: 'invitations.list', risk: 'read', retry: 'safe', input: empty,
  output: z.strictObject({ invitations: z.array(listedInvite) }),
  handler: async context => ({ invitations: await listInvitations(context) }),
})

export const invitesList = defineAdminAction({
  id: 'invites_list', title: '列出邀请', description: '通过兼容入口列出邀请码的使用次数、有效期和状态',
  permission: 'invitations.list', risk: 'read', retry: 'safe', input: empty,
  output: z.strictObject({ invites: z.array(listedInvite) }),
  handler: async context => ({ invites: await listInvitations(context) }),
})

export const invitationsCreate = defineAdminAction({
  id: 'invitations_create', title: '发放邀请码', description: '发放多次或批量单次邀请码，面板一次性领取，有效期使用 UTC',
  permission: 'invitations.create', risk: 'write', retry: 'idempotency_key',
  input: z.strictObject(invitationInput.shape).extend({ key }).refine(input => input.type !== 'batch' || input.count !== undefined),
  output: issuance,
  handler: (context, { key, ...params }) => issueInvitations(context, 'invitations_create', key, params),
})

export const invitesCreate = defineAdminAction({
  id: 'invites_create', title: '发放一天期邀请', description: '发放一个 24 小时内有效的单次邀请码，面板一次性领取',
  permission: 'invitations.create_24h', risk: 'write', retry: 'idempotency_key',
  input: z.strictObject({ key }), output: issuance,
  handler: (context, { key }) => issueInvitations(context, 'invites_create', key, null),
})

export const invitationsDelete = defineAdminAction({
  id: 'invitations_delete', title: '停用邀请码', description: '停用指定邀请码，保留兑换历史',
  permission: 'invitations.disable', risk: 'write', retry: 'safe', input: inviteId, output: ok,
  handler: (context, { id }) => disableInvitation(context, id, 'invitations_delete'),
})

export const invitesDelete = defineAdminAction({
  id: 'invites_delete', title: '停用邀请', description: '通过兼容入口停用指定邀请码，保留兑换历史',
  permission: 'invitations.disable', risk: 'write', retry: 'safe', input: inviteId, output: ok,
  handler: (context, { id }) => disableInvitation(context, id, 'invites_delete'),
})

export const emailDomainsList = defineAdminAction({
  id: 'email_domains_list', title: '列出注册邮箱域名', description: '读取允许注册的邮箱域名白名单',
  permission: 'registration.read', risk: 'read', retry: 'safe', input: empty,
  output: z.strictObject({ domains: z.array(z.string()) }),
  async handler(context) {
    requireGlobalScope(context.userScope)
    return { domains: await listEmailDomains(context.env.DB) }
  },
})

export const emailDomainsCreate = defineAdminAction({
  id: 'email_domains_create', title: '添加注册邮箱域名', description: '添加允许注册的邮箱域名',
  permission: 'registration.email_domains.create', risk: 'write', retry: 'idempotency_key',
  input: domain.extend({ key }), output: domain,
  async handler(context, { domain, key }) {
    requireGlobalScope(context.userScope)
    return runIdempotent(context, 'email_domains_create', key, { domain }, emailDomainInput, async insert => ({
      domain: await addEmailDomain(context.env.DB, domain, new Date(), value => [
        ...activePlanGuard(context), ...insert({ domain: value }), audit(context, 'email_domains_create', value),
      ]),
    }))
  },
})

export const emailDomainsDelete = defineAdminAction({
  id: 'email_domains_delete', title: '删除注册邮箱域名', description: '从注册邮箱域名白名单移除指定域名',
  permission: 'registration.email_domains.delete', risk: 'write', retry: 'safe', input: z.strictObject({ domain: z.string() }), output: ok,
  async handler(context, { domain }) {
    requireGlobalScope(context.userScope)
    await removeEmailDomain(context.env.DB, domain, activePlanGuard(context), value => audit(context, 'email_domains_delete', value, {}, true))
    return { ok: true as const }
  },
})

export const registrationList = defineAdminAction({
  id: 'system_registration_list', title: '查看注册模式', description: '读取当前注册模式',
  permission: 'registration.read', risk: 'read', retry: 'safe', input: empty, output: mode,
  async handler(context) {
    requireGlobalScope(context.userScope)
    return { mode: await getRegistrationMode(context.env.DB) }
  },
})

export const registrationUpdate = defineAdminAction({
  id: 'system_registration_update', title: '设置注册模式', description: '设置关闭、邀请或开放注册',
  permission: 'registration.mode.write', risk: 'write', retry: 'safe', input: mode, output: mode,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    await putRegistrationMode(context.env.DB, input.mode, new Date().toISOString(), [
      ...activePlanGuard(context), audit(context, 'system_registration_update', null, input),
    ])
    return input
  },
})

export const domainRestrictionUpdate = defineAdminAction({
  id: 'system_domain_restriction_update', title: '设置访问域名限制', description: '设置是否仅允许配置的面板和订阅域名访问',
  permission: 'registration.domain_restriction.write', risk: 'write', retry: 'safe', input: restriction, output: restriction,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    const before = await getDomainRestrictionEnabled(context.env.DB)
    await putDomainRestrictionEnabled(context.env.DB, input.enabled, [
      ...activePlanGuard(context), audit(context, 'domain.restriction', null, { before: { enabled: before }, after: input }),
    ])
    return input
  },
})


export const invitationsDeletePermanent = defineAdminAction({
  id: invitePurgeActionId, title: '永久删除邀请码',
  description: '永久删除停用且未使用的邀请码。先预览并在面板确认，再用审批引用执行。',
  permission: invitePurgePermission, risk: 'high', retry: 'approval',
  input: inviteId.extend({ approvalId: z.uuid().optional() }),
  output: z.strictObject({
    state: z.enum(['approval_required', 'deleted']), id: z.string(),
    approvalId: z.uuid().optional(), approvalUrl: z.string().optional(), expiresAt: z.number().optional(),
  }),
  async handler(context, { id, approvalId }) {
    requireGlobalScope(context.userScope)
    await importLegacyInvites(context.env)
    if (context.grantId && !approvalId) {
      return { state: 'approval_required' as const, id, ...await previewInvitePurge(context, id) }
    }
    const before = context.grantId && approvalId ? await consumeInvitePurge(context, id, approvalId) : []
    try {
      await deleteUnusedInviteCode(context.env.DB, id, before,
        audit(context, invitePurgeActionId, id, approvalId ? { approvalId } : {}, true))
    } catch (error) {
      if (context.grantId && planBatchAborted(error)) throw apiError(409, 'APPROVAL_EXPIRED', '审批失效，请重新预览')
      throw error
    }
    return { state: 'deleted' as const, id }
  },
})
