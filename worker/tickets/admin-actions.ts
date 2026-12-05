import { planBatchAborted, requireInBatch } from '../plans/service.js'
import { z } from 'zod'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { auditStatement, logAudit } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { activePlanGuard, planAudit, requireGlobalScope, runIdempotent } from '../plans/admin-runtime.js'
import { createNoticeSchema, updateNoticeSchema } from './schema.js'
import { createNotice, deleteNotice, listAllNotices, requireNotice, TicketError, updateNotice, closeTicketAsAdmin, listTicketQueue, readAdminTicket, reopenTicketAsAdmin, replyAsAdmin } from './service.js'

const noticeId = z.number().int().positive()
const notice = z.strictObject({
  id: noticeId, title: z.string(), body: z.string(), sortOrder: z.number(), visible: z.boolean(),
  publishedAt: z.string(), createdAt: z.string(), updatedAt: z.string(),
})
const result = z.strictObject({ notice })

async function runNotice<T>(operation: () => Promise<T>) {
  try {
    return await operation()
  } catch (error) {
    if (planBatchAborted(error)) throw apiError(409, 'VERSION_CONFLICT', '公告或委托已变化，请重新读取')
    if (error instanceof TicketError) throw apiError(error.status, error.code, error.message)
    throw error
  }
}

function audit(context: ActionContext, action: string, id: number | null, conditional = false) {
  return auditStatement(context.env.DB, context.principal.id, action, 'notices',
    id === null ? null : String(id), planAudit(context), undefined, conditional)
}

export const noticesList = defineAdminAction({
  id: 'notices_list', title: '查看公告', description: '读取公告及其草稿或已发布状态',
  permission: 'content.notices.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}), output: z.strictObject({ notices: z.array(notice) }),
  async handler(context) {
    requireGlobalScope(context.userScope)
    return { notices: await listAllNotices(context.env) }
  },
})

export const noticesCreate = defineAdminAction({
  id: 'notices_create', title: '新建公告草稿', description: '新建公告草稿。发布前使用公告更新操作预览实际影响范围。',
  permission: 'content.notices.create', risk: 'write', retry: 'idempotency_key',
  input: z.strictObject({ ...createNoticeSchema.shape, key: z.string().min(1).max(128) }), output: result,
  async handler(context, { key, ...input }) {
    requireGlobalScope(context.userScope)
    if (context.grantId && input.visible) throw apiError(400, 'VALIDATION_FAILED', '请先创建草稿，再发布')
    const db = context.env.DB
    return runIdempotent(context, 'notices_create', key, input, result, insert => runNotice(async () => ({
      notice: await createNotice(context.env, context.grantId ? { ...input, visible: false } : input, {
        before: [...activePlanGuard(context), ...insert({ pending: true })],
        after: [
          ...(context.grantId ? [db.prepare(`UPDATE mcp_idempotency
            SET result=json_object('pending',json('true'),'planId',CAST(last_insert_rowid() AS TEXT))
            WHERE grant_id=? AND action_id='notices_create' AND request_key=?`).bind(context.grantId, key)] : []),
          audit(context, 'notices_create', null),
        ],
      }),
    })), claim => runNotice(async () => ({ notice: await requireNotice(context.env, Number(claim.planId)) })))
  },
})

export const noticesUpdate = defineAdminAction({
  id: 'notices_update', title: '编辑或发布公告',
  description: '编辑草稿或单独发布。使用 previewOnly 查看变更前后的受众人数与版本。',
  permission: 'content.notices.write', risk: 'write', retry: 'safe',
  input: z.strictObject({
    ...updateNoticeSchema.shape, id: noticeId, previewOnly: z.boolean().optional(), expectedVersion: z.string().optional(),
  }),
  output: z.strictObject({
    notice: notice.optional(),
    preview: z.strictObject({ version: z.string(), before: z.number(), after: z.number() }).optional(),
  }),
  async handler(context, { id, previewOnly, expectedVersion, ...input }) {
    requireGlobalScope(context.userScope)
    const current = await runNotice(() => requireNotice(context.env, id))
    if (previewOnly) {
      const row = await context.env.DB.prepare('SELECT count(*) AS total FROM users WHERE enabled=1 AND deleted_at IS NULL')
        .first<{ total: number }>()
      const total = row?.total ?? 0
      return { preview: { version: current.updatedAt, before: current.visible ? total : 0, after: (input.visible ?? current.visible) ? total : 0 } }
    }
    if (context.grantId && input.visible !== undefined && input.visible !== current.visible) {
      if (!expectedVersion || Object.keys(input).some(field => field !== 'visible' && field !== 'publishedAt')) {
        throw apiError(400, 'VALIDATION_FAILED', '发布或撤回须单独操作并提交预览版本')
      }
    }
    if (context.grantId && current.visible && (input.title !== undefined || input.body !== undefined)) {
      throw apiError(409, 'VERSION_CONFLICT', '请先撤回公告，再编辑草稿')
    }
    if (!Object.keys(input).length) throw apiError(400, 'VALIDATION_FAILED', '至少需要一个字段')
    return { notice: await runNotice(() => updateNotice(context.env, id, input, {
      before: activePlanGuard(context), after: audit(context, 'notices_update', id, true),
      expectedVersion: context.grantId ? expectedVersion ?? current.updatedAt : undefined,
    })) }
  },
})

export const noticesDelete = defineAdminAction({
  id: 'notices_delete', title: '删除公告草稿',
  description: '删除公告草稿。已发布公告须先撤回。',
  permission: 'content.notices.delete', risk: 'write', retry: 'safe',
  input: z.strictObject({ id: noticeId }), output: z.strictObject({ ok: z.boolean() }),
  async handler(context, { id }) {
    requireGlobalScope(context.userScope)
    const guard = activePlanGuard(context)
    if (context.grantId) {
      const current = await runNotice(() => requireNotice(context.env, id))
      if (current.visible) throw apiError(409, 'VERSION_CONFLICT', '请先撤回公告')
      guard.push(requireInBatch(context.env.DB, 'EXISTS (SELECT 1 FROM notices WHERE id=? AND visible=0)', id))
    }
    await runNotice(() => deleteNotice(context.env, id, guard, audit(context, 'notices_delete', id, true)))
    return { ok: true }
  },
})

const ticket = z.looseObject({ id: z.number() })
const ticketPage = z.strictObject({
  tickets: z.array(ticket), total: z.number(), page: z.number(), pageSize: z.number(),
})

function raiseTicket(error: unknown): never {
  if (error instanceof TicketError) throw apiError(error.status, error.code, error.message)
  throw error
}

async function auditTicket(context: ActionContext, action: string, id: number) {
  await logAudit(context.env.DB, context.principal.id, action, 'tickets', String(id), planAudit(context))
}

export const ticketsList = defineAdminAction({
  id: 'tickets_list', title: '查看工单', description: '按状态分页读取工单队列',
  permission: 'tickets.read', risk: 'read', retry: 'safe',
  input: z.strictObject({
    status: z.enum(['open', 'closed']).nullable().optional(),
    page: z.number().int().min(1).optional(),
    pageSize: z.number().int().min(1).max(100).optional(),
  }),
  output: ticketPage,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    const page = input.page ?? 1
    const pageSize = input.pageSize ?? 20
    const result = await listTicketQueue(context.env, { status: input.status ?? null }, page, pageSize)
    return { tickets: result.tickets, total: result.total, page, pageSize }
  },
})

export const ticketsDetail = defineAdminAction({
  id: 'tickets_detail', title: '查看工单详情', description: '读取工单和回复',
  permission: 'tickets.read', risk: 'read', retry: 'safe',
  input: z.strictObject({ id: z.number().int().positive() }),
  output: z.strictObject({ ticket, replies: z.array(z.looseObject({ id: z.number() })) }),
  async handler(context, { id }) {
    requireGlobalScope(context.userScope)
    try {
      return await readAdminTicket(context.env, id)
    } catch (error) {
      raiseTicket(error)
    }
  },
})

export const ticketsReplies = defineAdminAction({
  id: 'tickets_replies', title: '回复工单', description: '以管理员身份回复工单。回复正文不写入审计',
  permission: 'tickets.reply', risk: 'write', retry: 'safe',
  input: z.strictObject({ id: z.number().int().positive(), body: z.string().trim().min(1).max(5_000) }),
  output: z.strictObject({ ticket, reply: z.looseObject({ id: z.number() }), reopened: z.boolean() }),
  async handler(context, { id, body }) {
    requireGlobalScope(context.userScope)
    try {
      const result = await replyAsAdmin(context.env, context.principal.id, id, body)
      await auditTicket(context, 'tickets_replies', id)
      return result
    } catch (error) {
      raiseTicket(error)
    }
  },
})

export const ticketsClose = defineAdminAction({
  id: 'tickets_close', title: '关闭工单', description: '关闭一条开启中的工单',
  permission: 'tickets.close', risk: 'write', retry: 'safe',
  input: z.strictObject({ id: z.number().int().positive() }), output: z.strictObject({ ticket }),
  async handler(context, { id }) {
    requireGlobalScope(context.userScope)
    try {
      const closed = await closeTicketAsAdmin(context.env, id)
      await auditTicket(context, 'tickets_close', id)
      return { ticket: closed }
    } catch (error) {
      raiseTicket(error)
    }
  },
})

export const ticketsReopen = defineAdminAction({
  id: 'tickets_reopen', title: '重新打开工单', description: '重新打开一条已关闭的工单',
  permission: 'tickets.reopen', risk: 'write', retry: 'safe',
  input: z.strictObject({ id: z.number().int().positive() }), output: z.strictObject({ ticket }),
  async handler(context, { id }) {
    requireGlobalScope(context.userScope)
    try {
      const opened = await reopenTicketAsAdmin(context.env, id)
      await auditTicket(context, 'tickets_reopen', id)
      return { ticket: opened }
    } catch (error) {
      raiseTicket(error)
    }
  },
})
