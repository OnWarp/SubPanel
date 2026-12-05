import { z } from 'zod'
import { defineAdminAction } from '../admin/actions/registry.js'
import { logAudit } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { planAudit, requireGlobalScope } from '../plans/admin-runtime.js'
import {
  agentApprovalDecidePermission,
  agentApprovalReadPermission,
  agentConnectionReadPermission,
  agentConnectionWritePermission,
  agentServicePermission,
  decideAgentApproval,
  listAgentConnections,
  readAgentApproval,
  updateAgentConnection,
  updateAgentService,
} from './admin-service.js'

const connection = z.strictObject({
  id: z.string(),
  administrator: z.string(),
  client: z.string(),
  permissions: z.array(z.string()),
  scope: z.union([z.literal('all'), z.array(z.string())]),
  lastUsedAt: z.number().nullable(),
  status: z.enum(['active', 'paused', 'revoked', 'expired']),
})

export const agentConnectionsList = defineAdminAction({
  id: 'agent_connections_list', title: '查看 Agent 连接',
  description: '读取 Agent 接入开关、服务地址和连接。扩大授权或重新启用已关闭的接入必须由管理员在面板完成，不能由委托自行签发',
  permission: agentConnectionReadPermission, risk: 'read', retry: 'safe',
  input: z.strictObject({
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z.string().max(1024).optional(),
  }),
  output: z.strictObject({
    enabled: z.boolean(),
    address: z.string().nullable(),
    connections: z.array(connection),
    nextCursor: z.string().optional(),
  }),
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    return listAgentConnections(context, input)
  },
})

const serviceResult = z.strictObject({
  enabled: z.boolean(),
  state: z.literal('approval_required').optional(),
  approvalId: z.uuid().optional(),
  approvalUrl: z.string().optional(),
  expiresAt: z.number().optional(),
  affectedConnections: z.number().int().optional(),
  affectedTasks: z.number().int().optional(),
})

export const agentServiceUpdate = defineAdminAction({
  id: 'agent_service_update', title: '设置 Agent 接入开关',
  description: '关闭接入前返回受影响的连接和任务数量，并要求面板确认。委托不能重新打开已关闭的接入，也不能签发新授权',
  permission: agentServicePermission, risk: 'high', retry: 'approval',
  input: z.strictObject({
    enabled: z.boolean(),
    issuer: z.string().nullable().optional(),
    approvalId: z.uuid().optional(),
  }),
  output: serviceResult,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    return updateAgentService(context, input)
  },
})

export const agentConnectionUpdate = defineAdminAction({
  id: 'agent_connection_update', title: '管理 Agent 连接',
  description: '暂停、撤销或缩小一条连接的授权。扩大权限会被拒绝，需要管理员在面板重新授权',
  permission: agentConnectionWritePermission, risk: 'write', retry: 'safe',
  input: z.strictObject({
    id: z.string().min(1).max(80),
    action: z.enum(['pause', 'revoke', 'restrict']),
    permissions: z.array(z.string().max(200)).max(10).optional(),
  }).superRefine((value, issue) => {
    if (value.action === 'restrict' && !value.permissions) issue.addIssue({ code: 'custom', path: ['permissions'], message: '缺少授权' })
    if (value.action !== 'restrict' && value.permissions) issue.addIssue({ code: 'custom', path: ['permissions'], message: '不能携带授权' })
  }),
  output: z.strictObject({ ok: z.literal(true) }),
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    return updateAgentConnection(context, input)
  },
})

export const agentApprovalDetail = defineAdminAction({
  id: 'agent_approval_detail', title: '查看 Agent 审批',
  description: '读取一条尚未消费的面板审批。目标变化后该审批不再可见',
  permission: agentApprovalReadPermission, risk: 'read', retry: 'safe',
  input: z.strictObject({ id: z.string().min(1).max(80) }),
  output: z.looseObject({ id: z.string() }),
  async handler(context, { id }) {
    requireGlobalScope(context.userScope)
    return readAgentApproval(context.env, context.principal.id, id)
  },
})

export const agentApprovalDecide = defineAdminAction({
  id: 'agent_approval_decide', title: '确认 Agent 审批',
  description: '由已登录的管理员在面板确认一次审批。委托调用会被拒绝，自报 confirmed 也不能代替确认',
  permission: agentApprovalDecidePermission, risk: 'write', retry: 'safe',
  input: z.strictObject({ id: z.string().min(1).max(80) }),
  output: z.strictObject({ ok: z.literal(true) }),
  async handler(context, { id }) {
    requireGlobalScope(context.userScope)
    if (context.grantId) throw apiError(403, 'FORBIDDEN', '请在管理面板确认审批')
    const result = await decideAgentApproval(context.env, context.principal, id)
    await logAudit(context.env.DB, context.principal.id, 'agent_approval_decide', 'mcp_approval', id, planAudit(context))
    return result
  },
})
