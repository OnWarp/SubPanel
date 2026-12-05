import { z } from 'zod'
import { BRAND_IMAGE_KINDS } from '../../shared/site-brand.js'
import { defineAdminAction } from '../admin/actions/registry.js'
import { logAudit } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { maintenanceFields, updateSiteSettings } from './admin-contract.js'
import { commitSiteApproval, siteApproval, siteApprovalResult } from './admin-approval.js'
import { LOGO_MAX_BYTES } from './asset-contract.js'
import { SiteSettingsService, validateMaintenanceMessage } from './settings-service.js'

export const uploadSiteAsset = defineAdminAction({
  id: 'site_assets_upload',
  title: '上传站点品牌图片',
  description: '上传经过净化的品牌图片，返回可在站点设置中引用的资源 ID',
  permission: 'site_assets.write',
  risk: 'write',
  retry: 'safe',
  input: z.strictObject({
    kind: z.enum(BRAND_IMAGE_KINDS),
    base64: z.base64().min(4).max(Math.ceil(LOGO_MAX_BYTES / 3) * 4).optional(),
  }),
  output: z.object({ asset: z.object({ id: z.string(), url: z.string().nullable(), mime: z.string(), size: z.number() }) }),
  async handler(context, { kind, base64 }) {
    const { AssetService } = await import('./asset-service.js')
    const { kindLimit } = await import('./image-codec.js')
    if (context.userScope !== 'all') throw apiError(403, 'FORBIDDEN', '需要全局权限')
    let body = context.uploadBody ?? null
    if (base64 !== undefined) {
      if (base64.length > Math.ceil(kindLimit(kind) / 3) * 4) {
        throw apiError(413, 'FILE_TOO_LARGE', '图片超过大小限制', { field: 'file' })
      }
      const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
      body = new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } })
    }
    const asset = await new AssetService(context.env.DB, context.env.DATA).upload(kind, body)
    await logAudit(context.env.DB, context.principal.id, 'site.asset.upload', 'site_asset', asset.id, {
      kind, source: context.grantId ? 'mcp' : 'web', requestId: context.requestId,
    })
    return { asset }
  },
})

export const updateMaintenance = defineAdminAction({
  id: 'site_maintenance_update',
  title: '更新维护模式',
  description: '开启维护需预览影响并在面板批准，随后携同一配置版本、参数和审批 ID 提交',
  permission: 'site_settings.maintenance.write',
  risk: 'high',
  retry: 'approval',
  input: z.strictObject({
    ...maintenanceFields,
    confirmMaintenance: z.literal(true).optional(),
    approvalId: z.uuid().optional(),
    dryRun: z.literal(true).optional(),
  }),
  output: z.object({
    settings: z.looseObject({ maintenanceEnabled: z.boolean(), maintenanceMessage: z.string(), version: z.number() }).optional(),
    ...siteApprovalResult.partial().shape,
  }),
  async handler(context, { confirmMaintenance, approvalId, version, dryRun, ...patch }) {
    if (context.userScope !== 'all' || (context.grantId && confirmMaintenance)) throw apiError(403, 'FORBIDDEN', '需要面板确认')
    if (dryRun && (!context.grantId || !patch.maintenanceEnabled || approvalId)) {
      throw apiError(400, 'VALIDATION_FAILED', '开启维护的预览不可携带审批凭证')
    }
    if (patch.maintenanceMessage !== undefined) {
      patch.maintenanceMessage = validateMaintenanceMessage(patch.maintenanceMessage)
    }
    const current = await new SiteSettingsService(context.env.DB).get()
    if (current.version !== version) throw apiError(409, 'VERSION_CONFLICT', '站点配置版本不匹配')
    const approval = patch.maintenanceEnabled
      ? await siteApproval(context, 'site_maintenance_update', String(version), patch,
        '用户页面和交互接口将暂时不可用。订阅下载和管理员入口仍可访问。', approvalId)
      : { statements: [] }
    if (approval.preview) return approval.preview
    const settings = await commitSiteApproval(() => updateSiteSettings(context.env.DB, context.principal.id, patch, {
      version, confirmMaintenance: context.grantId ? Boolean(approvalId) : confirmMaintenance,
    }, { source: context.grantId ? 'mcp' : 'web', requestId: context.requestId }, approval.statements))
    return { settings }
  },
})
