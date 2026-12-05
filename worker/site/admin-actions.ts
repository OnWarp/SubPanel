import { sitePatchSchema } from './admin-schema.js'
import { z } from 'zod'
import { auditStatement } from '../admin/audit.js'
import { applyDomainApproval, domainApproval, domainApprovalPermissions } from '../domains/admin-approval.js'
import { DomainService } from '../domains/domain-service.js'
import { apiError } from '../platform/api-error.js'
import { defineAdminAction } from '../admin/actions/registry.js'
import { activePlanGuard, planAudit, requireGlobalScope } from '../plans/admin-runtime.js'
import { SiteSettingsService, type SiteSettings } from './settings-service.js'

const settingsOutput = z.strictObject({
  settings: z.object({
    siteName: z.string(), siteShortName: z.string(), siteDescription: z.string(),
    primaryDomainId: z.string().nullable(), subscriptionDomainId: z.string().nullable(),
    basePath: z.string(), protocol: z.enum(['http', 'https']), version: z.number().int().nonnegative(),
    updatedBy: z.string().nullable(), updatedAt: z.string().nullable(), source: z.enum(['site_settings', 'legacy']), maintenanceEnabled: z.boolean(), maintenanceMessage: z.string(),
  }),
})

export const siteSettingsList = defineAdminAction({
  id: 'site_settings_list', title: '查看站点设置',
  description: '读取站点名称、访问路径、主域绑定和设置版本',
  permission: 'site_settings.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: settingsOutput,
  async handler(context) {
    requireGlobalScope(context.userScope)
    const settings = await new SiteSettingsService(context.env.DB).get()
    context.capture?.(settings)
    return { settings }
  },
})

function auditView(settings: SiteSettings) {
  const { updatedAt: _updatedAt, updatedBy: _updatedBy, source: _source, ...view } = settings
  return view
}

export const siteSettingsUpdate = defineAdminAction({
  id: 'site_settings_update', title: '更新站点设置',
  description: '更新站点设置，需要提交当前版本。主域变更需在面板确认后使用审批引用提交。',
  permission: domainApprovalPermissions.site_settings_update, risk: 'high', retry: 'approval',
  input: sitePatchSchema.extend({ ifMatch: z.number().int().nonnegative().optional(), approvalId: z.uuid().optional() }),
  output: z.strictObject({
    settings: settingsOutput.shape.settings.optional(), state: z.literal('approval_required').optional(),
    approvalId: z.uuid().optional(), approvalUrl: z.string().optional(), expiresAt: z.number().optional(),
    targets: z.array(z.strictObject({ purpose: z.enum(['panel', 'subscription']), id: z.string() })).optional(),
  }),
  async handler(context, { ifMatch, approvalId, confirmMaintenance, ...patch }) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    const service = new SiteSettingsService(db)
    let guard = activePlanGuard(context)
    if (context.grantId) {
      const current = await service.get()
      const targets: { purpose: 'panel' | 'subscription'; id: string }[] = []
      if (patch.primaryDomainId !== undefined && patch.primaryDomainId !== current.primaryDomainId) {
        targets.push({ purpose: 'panel', id: patch.primaryDomainId })
      }
      if (patch.subscriptionDomainId !== undefined && patch.subscriptionDomainId !== current.subscriptionDomainId) {
        targets.push({ purpose: 'subscription', id: patch.subscriptionDomainId })
      }
      if (targets.length) {
        const domains = new DomainService(db)
        for (const target of targets) {
          const binding = await domains.get(target.purpose, target.id)
          if (!binding.enabled || !binding.verifiedAt || binding.verificationStatus !== 'verified') {
            throw apiError(400, 'VALIDATION_FAILED', '域名须已验证并启用')
          }
        }
        const approval = await domainApproval(context, 'site_settings_update', { ...patch, confirmMaintenance, ifMatch }, targets, approvalId)
        if (approval.preview) return approval.preview
        guard = approval.statements
      } else if (approvalId) {
        throw apiError(409, 'APPROVAL_EXPIRED', '审批失效，请重新预览')
      }
    }
    const { settings } = await applyDomainApproval(() =>
      service.update(context.principal.id, context.webInput as typeof patch ?? patch, { ifMatch, version: patch.version, confirmMaintenance }, guard, (previous, next) =>
        auditStatement(db, context.principal.id, 'site.settings.update', 'site_settings', 'default', {
          before: auditView(previous), after: auditView(next), ...planAudit(context),
        })))
    context.capture?.(settings)
    return { settings }
  },
})
