import { z } from 'zod'
import { listAuditLogs } from './audit-list.js'
import { readAdminOverview } from './overview.js'
import { apiError } from '../platform/api-error.js'
import { broadcastActionId, broadcastPermission, deliverMailJob, enqueueBroadcast, previewBroadcast, readMailJob, stopMailJob } from './mail-jobs.js'
import { putSetting } from '../db/settings-repository.js'
import { adminStats, expiryReminders, reminderDays } from './service.js'
import { defineAdminAction, type ActionContext } from './actions/registry.js'
import { auditStatement, logAudit } from './audit.js'
import { mailContentSchema, mailTemplateKeySchema } from './mail-schema.js'
import { templateDefaults } from './templates.js'
import { activeGrant, activePlanGuard, planAudit, requestDigest, requireGlobalScope } from '../plans/admin-runtime.js'

const auditLog = z.looseObject({
  id: z.string(), action: z.string(), target_type: z.string(), detail: z.string(), created_at: z.string(),
})

export const auditLogsList = defineAdminAction({
  id: 'audit_logs_list', title: '查看管理日志',
  description: '按时间和操作分页读取管理日志。委托结果会去掉密码、令牌和密钥；可用游标续页，也可按来源、连接、操作和结果筛选',
  permission: 'audit.logs.read', risk: 'read', retry: 'safe',
  input: z.strictObject({
    page: z.number().int().min(1).optional(),
    pageSize: z.number().int().min(1).max(100).optional(),
    action: z.string().max(500).optional(),
    actor: z.string().max(80).optional(),
    from: z.string().max(40).optional(),
    to: z.string().max(40).optional(),
    cursor: z.string().max(1024).optional(),
    source: z.enum(['web', 'mcp']).optional(),
    connectionId: z.string().max(80).optional(),
    result: z.string().max(40).optional(),
  }),
  output: z.strictObject({
    logs: z.array(auditLog), total: z.number(), page: z.number(), pageSize: z.number(),
    pagination: z.strictObject({ page: z.number(), pageSize: z.number(), total: z.number(), pageCount: z.number() }),
    nextCursor: z.string().optional(),
  }),
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    return listAuditLogs(context.env.DB, input, Boolean(context.grantId), context.webInput === 'overview')
  },
})

const template = z.strictObject({
  key: mailTemplateKeySchema, subject: z.string(), body: z.string(), updated_at: z.string().optional(),
})

function mutationAudit(context: ActionContext, action: string, key: string) {
  return auditStatement(context.env.DB, context.principal.id, action, 'mail_templates', key, planAudit(context))
}

export const mailTemplatesList = defineAdminAction({
  id: 'mail_templates_list', title: '查看邮件模板', description: '读取默认和自定义邮件模板',
  permission: 'mail.templates.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: z.strictObject({ templates: z.array(template) }),
  async handler(context) {
    requireGlobalScope(context.userScope)
    const { results } = await context.env.DB.prepare('SELECT key,subject,body,updated_at FROM mail_templates')
      .all<z.infer<typeof template>>()
    return { templates: mailTemplateKeySchema.options.map(key => ({ key, ...templateDefaults[key], ...results.find(row => row.key === key) })) }
  },
})

export const mailTemplatesUpdate = defineAdminAction({
  id: 'mail_templates_update', title: '保存邮件模板', description: '修改指定邮件模板的主题与正文',
  permission: 'mail.templates.write', risk: 'write', retry: 'safe',
  input: z.strictObject({ ...mailContentSchema.shape, key: mailTemplateKeySchema }), output: template,
  async handler(context, { key, subject, body }) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    await db.batch([
      ...activePlanGuard(context),
      db.prepare(`INSERT INTO mail_templates(key,subject,body,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(key) DO UPDATE SET subject=excluded.subject,body=excluded.body,updated_at=excluded.updated_at`)
        .bind(key, subject, body, new Date().toISOString()),
      mutationAudit(context, 'mail_templates_update', key),
    ])
    return { key, subject, body }
  },
})

export const mailTemplatesDelete = defineAdminAction({
  id: 'mail_templates_delete', title: '恢复默认邮件模板', description: '移除指定模板的自定义内容并恢复默认模板',
  permission: 'mail.templates.write', risk: 'write', retry: 'safe',
  input: z.strictObject({ key: mailTemplateKeySchema }), output: z.strictObject({ ok: z.boolean() }),
  async handler(context, { key }) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    await db.batch([
      ...activePlanGuard(context),
      db.prepare('DELETE FROM mail_templates WHERE key=?').bind(key),
      mutationAudit(context, 'mail_templates_delete', key),
    ])
    return { ok: true }
  },
})

const broadcast = z.strictObject({
  id: z.string(), subject: z.string(), body: z.string().optional(),
  target: z.enum(['all', 'active', 'expiring']), status: z.enum(['sending', 'sent', 'partial', 'failed']),
  total: z.number(), sent: z.number(), failed: z.number(), created_by: z.string(), created_at: z.string(), sent_at: z.string().nullable(),
})

export const mailBroadcastsList = defineAdminAction({
  id: 'mail_broadcasts_list', title: '查看邮件群发状态', description: '按时间倒序读取最近 100 项群发任务和发送计数',
  permission: 'mail.broadcasts.read', risk: 'read', retry: 'safe',
  input: z.strictObject({ jobId: z.uuid().optional(), afterUserId: z.string().max(100).optional() }),
  output: z.strictObject({
    broadcasts: z.array(broadcast),
    items: z.array(z.strictObject({ user_id: z.string(), status: z.string() })).optional(),
    nextCursor: z.string().optional(),
  }),
  async handler(context, { jobId, afterUserId }) {
    requireGlobalScope(context.userScope)
    const columns = 'id,subject,target,status,total,sent,failed,created_by,created_at,sent_at'
    const { results } = await context.env.DB.prepare(`SELECT ${columns}${context.grantId ? '' : ',body'}
      FROM mail_broadcasts ORDER BY created_at DESC,id DESC LIMIT 100`).all<z.infer<typeof broadcast>>()
    if (!jobId) return { broadcasts: results }
    const row = await context.env.DB.prepare('SELECT id FROM admin_mail_jobs WHERE id=? AND grant_id=?')
      .bind(jobId, context.grantId).first()
    if (!row) throw apiError(404, 'OBJECT_NOT_FOUND', '群发任务不存在')
    const items = (await context.env.DB.prepare(`SELECT user_id,status FROM admin_mail_items
      WHERE job_id=? AND user_id>? ORDER BY user_id LIMIT 101`).bind(jobId, afterUserId ?? '')
      .all<{ user_id: string; status: string }>()).results
    return { broadcasts: results.filter(result => result.id === jobId), items: items.slice(0, 100),
      ...(items.length > 100 ? { nextCursor: items[99].user_id } : {}) }
  },
})

const reminders = z.strictObject({ reminder_days: z.number().int().min(1).max(365) })

export const remindersList = defineAdminAction({
  id: 'system_reminders_list', title: '查看到期提醒策略', description: '读取提前多少天发送订阅到期提醒',
  permission: 'mail.reminders.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: reminders,
  async handler(context) {
    requireGlobalScope(context.userScope)
    return { reminder_days: await reminderDays(context.env.DB) }
  },
})

export const remindersUpdate = defineAdminAction({
  id: 'system_reminders_update', title: '设置到期提醒策略', description: '配置订阅到期提醒的提前天数',
  permission: 'mail.reminders.write', risk: 'write', retry: 'safe', input: reminders, output: reminders,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    await putSetting(db, 'reminder_days', input.reminder_days, new Date().toISOString(), [
      ...activePlanGuard(context),
      auditStatement(db, context.principal.id, 'system_reminders_update', 'system', null,
        { ...planAudit(context), reminder_days: input.reminder_days }),
    ])
    return input
  },
})

export const mailBroadcastsCreate = defineAdminAction({
  id: 'mail_broadcasts_create', title: '审批、发起或取消邮件群发',
  description: '先预览收件范围，面板确认后用原参数和审批引用登记任务。可取消本连接任务未发送的邮件。',
  permission: broadcastPermission, risk: 'high', retry: 'approval',
  input: z.strictObject({
    ...mailContentSchema.partial().shape, target: z.enum(['all', 'active', 'expiring']).optional(),
    approvalId: z.uuid().optional(), cancelJobId: z.uuid().optional(),
  }),
  output: z.strictObject({
    id: z.uuid().optional(), status: z.enum(['sending', 'sent', 'partial', 'failed']).optional(),
    total: z.number().optional(), sent: z.number().optional(), failed: z.number().optional(),
    approvalId: z.uuid().optional(), approvalUrl: z.string().optional(), expiresAt: z.number().optional(), count: z.number().optional(),
  }),
  async handler(context, { subject, body, target, approvalId, cancelJobId }) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    if (cancelJobId) {
      if (!context.grantId || subject || body || target || approvalId) throw apiError(400, 'VALIDATION_FAILED', '取消参数无效')
      await stopMailJob(context, cancelJobId)
      return deliverMailJob(db, cancelJobId, 0)
    }
    if (!subject || !body || !target) throw apiError(400, 'VALIDATION_FAILED', '缺少邮件内容或发送范围')
    const input = { subject, body, target }
    if (context.grantId && !approvalId) return previewBroadcast(context, input)
    if (context.grantId && approvalId) {
      const existing = await db.prepare(`SELECT a.id FROM mcp_approvals a JOIN admin_mail_jobs j ON j.id=a.id
        WHERE a.id=? AND a.action_id=? AND a.grant_id=? AND a.parameter_digest=? AND a.consumed_at IS NOT NULL`)
        .bind(approvalId, broadcastActionId, context.grantId, await requestDigest(input)).first()
      if (existing) return readMailJob(db, approvalId)
    }
    const jobId = await enqueueBroadcast(context, input, approvalId)
    if (context.grantId) return readMailJob(db, jobId)
    // Keep the existing web endpoint synchronous. Durable item claims allow the
    // scheduled runner to take over if the web request is interrupted.
    let result = await deliverMailJob(db, jobId)
    for (let offset = 20; result.status === 'sending' && offset < result.total; offset += 20) {
      result = await deliverMailJob(db, jobId)
    }
    return result
  },
})

export const overviewList = defineAdminAction({
  id: 'overview_list', title: '查看管理总览',
  description: '读取管理首页的汇总、系统状态和待关注事项',
  permission: 'overview.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: z.looseObject({ generatedAt: z.string() }),
  async handler(context) {
    requireGlobalScope(context.userScope)
    return readAdminOverview(context.env)
  },
})

export const statsList = defineAdminAction({
  id: 'stats_list', title: '查看管理统计',
  description: '读取用户、工单、套餐、分组、节点和订阅的汇总数量',
  permission: 'stats.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: z.looseObject({}),
  async handler(context) {
    requireGlobalScope(context.userScope)
    return adminStats(context.env.DB)
  },
})

const reminderResult = z.strictObject({
  processed: z.number(), sent: z.number(), failed: z.number(), skipped: z.number(),
})

export const jobsExpiryRemindersCreate = defineAdminAction({
  id: 'jobs_expiry_reminders_create', title: '发送到期提醒',
  description: '按当前提醒策略发送订阅到期邮件，并在执行前复核授权',
  permission: 'jobs.expiry_reminders', risk: 'write', retry: 'safe',
  input: z.strictObject({}), output: reminderResult,
  async handler(context) {
    requireGlobalScope(context.userScope)
    if (context.grantId) await activeGrant(context.env.DB, context.grantId, context.grantRevision)
    const result = await expiryReminders(context.env)
    await logAudit(context.env.DB, context.principal.id, 'jobs_expiry_reminders_create', 'jobs', null, planAudit(context))
    return result
  },
})
