import { z } from 'zod'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { auditStatement } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { planAudit, requireGlobalScope, runIdempotent } from '../plans/admin-runtime.js'
import { planBatchAborted } from '../plans/service.js'
import {
  clientAppDeleteActionId,
  consumeClientAppDeleteApproval,
  openClientAppDeleteApproval,
} from './approval.js'
import {
  clientAppEnabledSchema,
  clientAppIdSchema,
  clientAppReorderSchema,
  clientAppSchema,
  clientAppWriteSchema,
} from './schema.js'
import {
  createClientApp,
  deleteClientApp,
  raiseClientAppsError,
  readClientApps,
  reorderClientApps,
  setClientAppEnabled,
  updateClientApp,
} from './service.js'

const listResult = z.strictObject({ apps: z.array(clientAppSchema) })
const appResult = z.strictObject({ app: clientAppSchema })

function audit(
  context: ActionContext,
  action: string,
  targetId: string | null,
  detail: Record<string, unknown> = {},
  onlyAfterChange = false,
) {
  return auditStatement(context.env.DB, context.principal.id, action, 'client_apps', targetId, {
    ...planAudit(context), ...detail,
  }, new Date().toISOString(), onlyAfterChange)
}

export const clientAppsList = defineAdminAction({
  id: 'client_apps_list', title: '查看客户端链接', description: '读取客户端安装链接、平台、排序和启停状态',
  permission: 'content.client_apps.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: listResult,
  async handler(context) {
    requireGlobalScope(context.userScope)
    return { apps: await readClientApps(context.env.DB) }
  },
})

export const clientAppsCreate = defineAdminAction({
  id: 'client_apps_create', title: '添加客户端链接',
  description: '添加一条安装链接。仅接受 https 与 itms-services 下载清单，未指定排序时追加到末尾。支持幂等重试',
  permission: 'content.client_apps.write', risk: 'write', retry: 'idempotency_key',
  input: clientAppWriteSchema.extend({ key: z.string().min(1).max(128) }), output: appResult,
  handler(context, { key, ...input }) {
    requireGlobalScope(context.userScope)
    return runIdempotent(context, 'client_apps_create', key, input, appResult, async () => {
      try {
        const app = await createClientApp(context.env.DB, input)
        await context.env.DB.batch([audit(context, 'client_apps_create', app.id)])
        return { app }
      } catch (error) {
        raiseClientAppsError(error)
      }
    }, async () => {
      const apps = await readClientApps(context.env.DB)
      const app = apps.at(-1)
      if (!app) throw apiError(404, 'CLIENT_APP_NOT_FOUND', '客户端不存在')
      return { app }
    })
  },
})

export const clientAppsUpdate = defineAdminAction({
  id: 'client_apps_update', title: '编辑客户端链接',
  description: '修改名称、平台、安装链接、说明、图标和排序。仅接受 https 与 itms-services 下载清单',
  permission: 'content.client_apps.write', risk: 'write', retry: 'safe',
  input: clientAppWriteSchema.extend({ id: clientAppIdSchema }), output: appResult,
  async handler(context, { id, ...input }) {
    requireGlobalScope(context.userScope)
    try {
      const app = await updateClientApp(context.env.DB, id, input)
      await context.env.DB.batch([audit(context, 'client_apps_update', id)])
      return { app }
    } catch (error) {
      raiseClientAppsError(error)
    }
  },
})

export const clientAppsEnabled = defineAdminAction({
  id: 'client_apps_enabled', title: '启用或停用客户端链接',
  description: '停用后链接立即从用户端消失，用户端只读取已启用的链接',
  permission: 'content.client_apps.write', risk: 'write', retry: 'safe',
  input: z.strictObject({ ...clientAppEnabledSchema.shape, id: clientAppIdSchema }), output: appResult,
  async handler(context, { id, enabled }) {
    requireGlobalScope(context.userScope)
    try {
      const app = await setClientAppEnabled(context.env.DB, id, enabled)
      await context.env.DB.batch([audit(context, 'client_apps_enabled', id, { enabled })])
      return { app }
    } catch (error) {
      raiseClientAppsError(error)
    }
  },
})

export const clientAppsReorder = defineAdminAction({
  id: 'client_apps_reorder', title: '调整客户端顺序',
  description: '按给定顺序重排客户端链接，需要提交当前全部编号，缺项会被拒绝',
  permission: 'content.client_apps.write', risk: 'write', retry: 'safe',
  input: clientAppReorderSchema, output: listResult,
  async handler(context, { ids }) {
    requireGlobalScope(context.userScope)
    try {
      const apps = await reorderClientApps(context.env.DB, ids)
      await context.env.DB.batch([audit(context, 'client_apps_reorder', null)])
      return { apps }
    } catch (error) {
      raiseClientAppsError(error)
    }
  },
})

export const clientAppsDelete = defineAdminAction({
  id: clientAppDeleteActionId, title: '删除客户端链接',
  description: '永久删除一条安装链接。委托删除先返回审批，管理员在面板确认后用审批编号再次提交',
  permission: 'content.client_apps.write', risk: 'high', retry: 'approval',
  input: z.strictObject({ id: clientAppIdSchema, approvalId: z.uuid().optional() }),
  output: z.strictObject({
    state: z.enum(['approval_required', 'deleted']), id: z.string(),
    approvalId: z.uuid().optional(), approvalUrl: z.string().optional(), expiresAt: z.number().optional(),
  }),
  async handler(context, { id, approvalId }) {
    requireGlobalScope(context.userScope)
    if (context.grantId && !approvalId) {
      return { state: 'approval_required' as const, id, ...await openClientAppDeleteApproval(context, id) }
    }
    // The approval consumption, the delete and the audit commit together, so an
    // expired approval leaves the row in place.
    const guard = context.grantId && approvalId
      ? await consumeClientAppDeleteApproval(context, id, approvalId)
      : []
    try {
      await deleteClientApp(context.env.DB, id, () => [
        ...guard,
        audit(context, clientAppDeleteActionId, id, approvalId ? { approvalId } : {}, true),
      ])
    } catch (error) {
      if (context.grantId && planBatchAborted(error)) throw apiError(409, 'APPROVAL_EXPIRED', '审批失效，请重新预览')
      raiseClientAppsError(error)
    }
    return { state: 'deleted' as const, id }
  },
})
