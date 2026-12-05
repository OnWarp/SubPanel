import { z } from 'zod'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { logAudit } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { readCryptoMaterial } from '../platform/crypto.js'
import { commitSiteApproval, siteApproval, siteApprovalResult } from '../site/admin-approval.js'
import { configurationSchema, domainTarget, domainView } from './admin-contract.js'
import { resolveAddresses } from './dns-txt.js'
import { DomainService } from './domain-service.js'
import { platformDomainAdapter } from './platform-adapter.js'

function service(context: ActionContext) {
  if (context.userScope !== 'all') throw apiError(403, 'FORBIDDEN', '需要全局权限')
  return new DomainService(context.env.DB)
}

function audit(context: ActionContext, action: string, type: string, id: string, detail: Record<string, unknown>) {
  return logAudit(context.env.DB, context.principal.id, action, type, id, {
    ...detail, source: context.grantId ? 'mcp' : 'web', requestId: context.requestId,
  })
}

export const platformInventory = defineAdminAction({
  id: 'system_domains_platform_inventory_list',
  title: '平台域名清单',
  description: '读取平台已配置的域名',
  permission: 'domains.read',
  risk: 'read',
  retry: 'safe',
  input: z.strictObject({}),
  output: z.object({ available: z.boolean(), hostnames: z.array(z.string()) }),
  async handler(context) {
    service(context)
    const adapter = platformDomainAdapter(context.env as Env & Parameters<typeof platformDomainAdapter>[0])
    return { available: adapter.available, hostnames: adapter.available ? await adapter.listHostnames() : [] }
  },
})

export const configureDomains = defineAdminAction({
  id: 'system_domains_configuration_update',
  title: '更新域名配置',
  description: '切换面板及订阅主域名并保存启用列表。先返回影响预览，管理员在面板批准后提交',
  permission: 'domains.configuration.write',
  risk: 'high',
  retry: 'approval',
  input: configurationSchema.extend({ approvalId: z.uuid().optional() }),
  output: z.looseObject({
    panel: z.array(domainView).optional(), subscription: z.array(domainView).optional(), version: z.number().optional(),
    primaryPanelDomainId: z.string().optional(), primarySubscriptionDomainId: z.string().optional(),
    warnings: z.array(z.string()).optional(), ...siteApprovalResult.partial().shape,
  }),
  async handler(context, { approvalId, ...input }) {
    const domains = service(context)
    const approval = await siteApproval(context, 'system_domains_configuration_update', String(input.version), input,
      '变更主域名及域名准入列表，部分用户或订阅客户端可能需要更换入口。', approvalId)
    if (approval.preview) return approval.preview
    const result = await commitSiteApproval(() => domains.configure(context.principal.id, input, approval.statements))
    await audit(context, 'domain.configure', 'site_settings', 'default', {
      version: result.version, primaryPanelDomainId: result.primaryPanelDomainId,
      primarySubscriptionDomainId: result.primarySubscriptionDomainId, enabledIds: input.enabledIds, warnings: result.warnings,
    })
    return result
  },
})

export const checkDomain = defineAdminAction({
  id: 'system_domains_check_create',
  title: '检测域名',
  description: '检查已登记域名的 DNS 状态并记录结果',
  permission: 'domains.check',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject(domainTarget),
  output: z.object({ domain: domainView }),
  async handler(context, { purpose, id }) {
    const domains = service(context)
    const before = await domains.get(purpose, id)
    const domain = await domains.check(purpose, id, resolveAddresses)
    await audit(context, 'domain.check', 'domain_binding', id, { purpose, hostname: domain.hostname, before, after: domain, lastCheckResult: domain.lastCheckResult })
    return { domain }
  },
})

export const removalTicket = defineAdminAction({
  id: 'system_domains_removal_ticket_create',
  title: '申请域名移除凭证',
  description: '经已验证的替代面板域名申请短期移除凭证',
  permission: 'domains.removal_ticket',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject(domainTarget),
  output: z.object({ ticket: z.string(), expiresAt: z.string() }),
  async handler(context, { purpose, id }) {
    const domains = service(context)
    const host = await context.requestHost?.()
    if (!host) throw apiError(403, 'FORBIDDEN', '无法确认当前面板域名')
    const { env, principal } = context
    const { sessionKey } = await readCryptoMaterial(env.DATA, env)
    const result = await domains.issueRemovalTicket(sessionKey, principal.id, purpose, id, host)
    await audit(context, 'domain.removal_ticket', 'domain_binding', id, { purpose, expiresAt: result.expiresAt })
    return result
  },
})

export const retireDomain = defineAdminAction({
  id: 'system_domains_retire_create',
  title: '停用域名',
  description: '停用域名及对应绑定。先返回影响预览，管理员在面板批准后提交',
  permission: 'domains.retire',
  risk: 'high',
  retry: 'approval',
  input: z.strictObject({ ...domainTarget, approvalId: z.uuid().optional() }),
  output: z.looseObject({ domain: domainView.optional(), warning: z.string().nullable().optional(), ...siteApprovalResult.partial().shape }),
  async handler(context, { purpose, id, approvalId }) {
    const domains = service(context)
    const before = await domains.get(purpose, id)
    const approval = await siteApproval(context, 'system_domains_retire_create', before.updatedAt,
      { purpose, id, hostname: before.hostname }, '停用此域名下的所有访问绑定。', approvalId)
    if (approval.preview) return approval.preview
    const domain = await commitSiteApproval(() =>
      domains.retire(purpose, id, approval.statements, context.grantId ? before.updatedAt : undefined))
    await audit(context, 'domain.retire', 'domain_binding', id, { purpose, hostname: domain.hostname, before, after: domain })
    return { domain, warning: purpose === 'subscription' ? 'SUBSCRIPTION_CLIENTS_MAY_NEED_UPDATE' : null }
  },
})
