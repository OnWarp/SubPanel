import { z } from 'zod'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { auditStatement } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'
import { requireGlobalScope } from '../plans/admin-runtime.js'
import { getChannelProvider, getNotificationEvent, listChannelProviders, listNotificationEvents, policyPriorities, type PolicyPriority } from './core/registry.js'
import { listPolicies, setAdminPolicy } from './core/policy.js'
import { DEFAULT_LOCALE, listTemplates, renderTemplateText, resetTemplate, saveTemplateVersion, TemplateValidationError, validateTemplateDraft, type TemplateDraft } from './core/templates.js'
import { retryDelivery } from './core/delivery.js'
import { listProducerModes, listRecentShadowMismatches, producerModes, readProducerMode, type ProducerMode } from './core/producer-switch.js'
import {
  callTelegramBotApi, parseTelegramConfig, resolveTelegramBotToken, resolveTelegramWebhookSecret, resolveTelegramWebhookUrl,
} from './core/telegram-provider.js'

// Unified notification center admin operations (P1 core). Registered in the
// shared Admin Action Registry, so they are also exposed as MCP tools; the
// HTTP routes live in core/routes.ts under /api/admin/notifications.

const eventIdParam = z.string().min(1).max(128)
const channelIdParam = z.string().min(1).max(64)
const priorityInput = z.enum(policyPriorities as [PolicyPriority, ...PolicyPriority[]])
const pageInput = z.coerce.number().int().min(1).default(1)
const pageSizeInput = z.coerce.number().int().min(1).max(200).default(20)

function audit(context: ActionContext, action: string, id: string | null) {
  return auditStatement(context.env.DB, context.principal.id, action, 'notification_center', id, { source: 'core' })
}

const eventNotFound = () => apiError(404, 'NOTIFICATION_EVENT_NOT_FOUND', '未找到通知事件')
const channelNotFound = () => apiError(404, 'NOTIFICATION_CHANNEL_NOT_FOUND', '未找到通知渠道')
const deliveryNotFound = () => apiError(404, 'NOTIFICATION_DELIVERY_NOT_FOUND', '未找到投递任务')

function requireEvent(eventId: string) {
  const event = getNotificationEvent(eventId)
  if (!event) throw eventNotFound()
  return event
}

function requireChannel(channelId: string) {
  const provider = getChannelProvider(channelId)
  if (!provider) throw channelNotFound()
  return provider
}

const eventsListOutput = z.strictObject({
  events: z.array(z.strictObject({
    id: z.string(), category: z.string(), title: z.string(), audience: z.string(), kind: z.string(),
    variables: z.array(z.string()), defaultTemplate: z.string(), supportedChannels: z.array(z.string()),
    policies: z.array(z.strictObject({ channelId: z.string(), priority: z.string(), source: z.string() })),
  })),
})

export const centerEventsList = defineAdminAction({
  id: 'notification_center_events_list', title: '查看通知中心事件', description: '列出已注册的统一通知事件及其策略矩阵状态',
  permission: 'notifications.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}),
  output: eventsListOutput,
  async handler(context) {
    const db = context.env.DB
    const policies = await listPolicies(db)
    const byEvent = new Map<string, Map<string, string>>()
    for (const row of policies as { event_id: string; channel_id: string; priority: string }[]) {
      if (!byEvent.has(row.event_id)) byEvent.set(row.event_id, new Map())
      byEvent.get(row.event_id)!.set(row.channel_id, row.priority)
    }
    return {
      events: listNotificationEvents().map(event => ({
        id: event.id, category: event.category, title: event.title, audience: event.audience, kind: event.kind,
        variables: [...event.variables], defaultTemplate: event.defaultTemplate, supportedChannels: [...event.supportedChannels],
        // In-app is always on and has no policy switch; the matrix lists
        // only the external channels.
        policies: listChannelProviders().filter(provider => provider.id !== 'inapp').map(provider => ({
          channelId: provider.id,
          priority: byEvent.get(event.id)?.get(provider.id)
            ?? (event.kind === 'transactional' ? 'required' : 'optional'),
          source: byEvent.get(event.id)?.has(provider.id) ? 'custom' : 'default',
        })),
      })),
    }
  },
})

export const centerPoliciesList = defineAdminAction({
  id: 'notification_center_policies_list', title: '查看通知策略矩阵', description: '列出每个事件×渠道的管理员优先级',
  permission: 'notifications.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}),
  output: z.strictObject({ policies: z.array(z.strictObject({
    eventId: z.string(), channelId: z.string(), priority: z.string(), updatedAt: z.string(),
  })) }),
  async handler(context) {
    const rows = await listPolicies(context.env.DB) as { event_id: string; channel_id: string; priority: string; updated_at: string }[]
    return { policies: rows.filter(row => row.channel_id !== 'inapp').map(row => ({ eventId: row.event_id, channelId: row.channel_id, priority: row.priority, updatedAt: row.updated_at })) }
  },
})

export const centerPoliciesUpdate = defineAdminAction({
  id: 'notification_center_policies_update', title: '更新通知策略', description: '设置事件×渠道优先级为 required（必达）/ optional（普通，用户自行开关，默认关）/ disabled（停用）；disabled 会立即取消待投递任务',
  permission: 'notifications.policies.write', risk: 'write', retry: 'safe',
  input: z.strictObject({ eventId: eventIdParam, channelId: channelIdParam, priority: priorityInput }),
  output: z.strictObject({ eventId: z.string(), channelId: z.string(), priority: z.string() }),
  async handler(context, input) {
    const event = requireEvent(input.eventId)
    requireChannel(input.channelId)
    if (event.kind === 'transactional') throw apiError(422, 'POLICY_NOT_EDITABLE', '事务性消息策略独立，不在此调整')
    await audit(context, 'notification_center_policies_update', input.eventId).run()
    await setAdminPolicy(context.env.DB, input.eventId, input.channelId, input.priority)
    return { eventId: input.eventId, channelId: input.channelId, priority: input.priority }
  },
})

export const centerChannelsList = defineAdminAction({
  id: 'notification_center_channels_list', title: '查看通知渠道', description: '列出已注册渠道 Provider、全局开关与配置',
  permission: 'notifications.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}),
  output: z.strictObject({ channels: z.array(z.strictObject({
    id: z.string(), title: z.string(), enabled: z.boolean(), capabilities: z.looseObject({}), config: z.looseObject({}),
    registered: z.boolean(), configured: z.boolean(), configProblems: z.array(z.string()),
  })) }),
  async handler(context) {
    const { results } = await context.env.DB.prepare('SELECT id, title, enabled, capabilities, config FROM notification_channels ORDER BY id').all<{
      id: string; title: string; enabled: number; capabilities: string; config: string
    }>()
    const channels = []
    for (const row of results) {
      // In-app is always on; it has no channel switch to list.
      if (row.id === 'inapp') continue
      const provider = getChannelProvider(row.id)
      let config: unknown = {}
      try { config = JSON.parse(row.config || '{}') } catch { /* invalid config reported below */ }
      const problems = provider ? await provider.validateConfig(context.env, config) : ['provider not registered']
      channels.push({
        id: row.id, title: row.title, enabled: row.enabled === 1,
        capabilities: provider?.capabilities ?? JSON.parse(row.capabilities || '{}'),
        config: (config ?? {}) as Record<string, unknown>,
        registered: Boolean(provider), configured: problems.length === 0, configProblems: problems,
      })
    }
    return { channels }
  },
})

export const centerChannelUpdate = defineAdminAction({
  id: 'notification_center_channel_update', title: '更新通知渠道', description: '启停渠道或修改渠道配置；新渠道默认禁用',
  permission: 'notifications.channels.write', risk: 'write', retry: 'safe',
  input: z.strictObject({ id: channelIdParam, enabled: z.boolean().optional(), config: z.record(z.string(), z.unknown()).optional() }),
  output: z.strictObject({ id: z.string(), enabled: z.boolean(), config: z.looseObject({}) }),
  async handler(context, input) {
    const provider = requireChannel(input.id)
    const db = context.env.DB
    const row = await db.prepare('SELECT enabled, config FROM notification_channels WHERE id=?').bind(input.id)
      .first<{ enabled: number; config: string }>()
    if (!row) throw channelNotFound()
    const enabled = input.enabled ?? row.enabled === 1
    const config = input.config ?? (() => { try { return JSON.parse(row.config || '{}') } catch { return {} } })()
    const problems = await provider.validateConfig(context.env, config)
    if (problems.length && input.config !== undefined) throw apiError(422, 'CHANNEL_CONFIG_INVALID', `渠道配置无效：${problems.join('; ')}`)
    await db.batch([
      audit(context, 'notification_center_channel_update', input.id),
      db.prepare('UPDATE notification_channels SET enabled=?, config=?, updated_at=? WHERE id=?')
        .bind(enabled ? 1 : 0, JSON.stringify(config), new Date().toISOString(), input.id),
    ])
    return { id: input.id, enabled, config: config as Record<string, unknown> }
  },
})

export const centerChannelTest = defineAdminAction({
  id: 'notification_center_channel_test', title: '测试通知渠道', description: '向指定地址发送一条渠道测试消息',
  permission: 'notifications.channels.test', risk: 'write', retry: 'safe',
  input: z.strictObject({ id: channelIdParam, address: z.string().min(1).max(512) }),
  output: z.strictObject({ id: z.string(), ok: z.boolean() }),
  async handler(context, input) {
    const provider = requireChannel(input.id)
    const row = await context.env.DB.prepare('SELECT config, enabled FROM notification_channels WHERE id=?').bind(input.id)
      .first<{ config: string; enabled: number }>()
    if (!row) throw channelNotFound()
    if (!row.enabled) throw apiError(409, 'CHANNEL_DISABLED', '渠道未启用，无法测试')
    let config: unknown = {}
    try { config = JSON.parse(row.config || '{}') } catch { config = {} }
    const ok = await provider.test(context.env, config, input.address)
    await audit(context, 'notification_center_channel_test', input.id).run()
    return { id: input.id, ok }
  },
})

export const centerTemplatesList = defineAdminAction({
  id: 'notification_center_templates_list', title: '查看事件模板', description: '列出某事件的全部模板版本（主模板、渠道覆盖、语言版本）',
  permission: 'notifications.read', risk: 'read', retry: 'safe',
  input: z.strictObject({ eventId: eventIdParam }),
  output: z.strictObject({ eventId: z.string(), templates: z.array(z.looseObject({})) }),
  async handler(context, { eventId }) {
    requireEvent(eventId)
    const templates = await listTemplates(context.env.DB, eventId)
    return { eventId, templates: templates.filter(t => t.channel_id !== 'inapp').map(t => ({ ...t })) }
  },
})

const templateDraftInput = {
  eventId: eventIdParam,
  channelId: channelIdParam.optional(),
  locale: z.string().min(2).max(20).optional(),
  subject: z.string().max(200).nullable().optional(),
  body: z.string().min(1).max(8000),
}

export const centerTemplateUpdate = defineAdminAction({
  id: 'notification_center_template_update', title: '保存事件模板', description: '校验并保存新版本模板；未知变量、非法链接或超长内容会被拒绝',
  permission: 'notifications.templates.write', risk: 'write', retry: 'safe',
  input: z.strictObject(templateDraftInput),
  output: z.strictObject({ template: z.looseObject({}) }),
  async handler(context, input) {
    const event = requireEvent(input.eventId)
    if (input.channelId && input.channelId !== "*") requireChannel(input.channelId)
    const draft: TemplateDraft = { channelId: input.channelId, locale: input.locale, subject: input.subject, body: input.body }
    try {
      const template = await saveTemplateVersion(context.env.DB, event, draft, context.principal.id)
      await audit(context, 'notification_center_template_update', input.eventId).run()
      return { template: { ...template } }
    } catch (error) {
      if (error instanceof TemplateValidationError) {
        throw apiError(422, 'TEMPLATE_INVALID', error.errors.join('; '), { errors: [...error.errors] })
      }
      throw error
    }
  },
})

export const centerTemplatePreview = defineAdminAction({
  id: 'notification_center_template_preview', title: '预览事件模板', description: '用示例变量渲染模板草稿，并报告校验问题',
  permission: 'notifications.read', risk: 'read', retry: 'safe',
  input: z.strictObject({ ...templateDraftInput, body: z.string().max(8000).optional(), values: z.record(z.string(), z.string()).optional() }),
  output: z.strictObject({
    ok: z.boolean(), errors: z.array(z.string()),
    rendered: z.strictObject({ subject: z.string().nullable(), text: z.string(), html: z.string() }).nullable(),
  }),
  async handler(_context, input) {
    const event = requireEvent(input.eventId)
    if (input.channelId && input.channelId !== "*") requireChannel(input.channelId)
    const draft: TemplateDraft = {
      channelId: input.channelId ?? '*', locale: input.locale ?? DEFAULT_LOCALE,
      subject: input.subject ?? null, body: input.body ?? '',
    }
    const errors = input.body === undefined ? ['body is required for preview'] : validateTemplateDraft(event, draft)
    const values: Record<string, unknown> = { time: new Date().toISOString(), ...(input.values ?? {}) }
    const rendered = errors.length === 0
      ? renderTemplateText(draft.subject ?? null, draft.body, values)
      : null
    return { ok: errors.length === 0, errors, rendered }
  },
})

export const centerTemplateReset = defineAdminAction({
  id: 'notification_center_template_reset', title: '重置事件模板', description: '将模板恢复为种子版本（以新版本保存）',
  permission: 'notifications.templates.write', risk: 'write', retry: 'safe',
  input: z.strictObject({ eventId: eventIdParam, channelId: channelIdParam.optional(), locale: z.string().min(2).max(20).optional() }),
  output: z.strictObject({ template: z.looseObject({}) }),
  async handler(context, input) {
    const event = requireEvent(input.eventId)
    if (input.channelId && input.channelId !== "*") requireChannel(input.channelId)
    try {
      const template = await resetTemplate(context.env.DB, event, input.channelId ?? '*', input.locale ?? DEFAULT_LOCALE, context.principal.id)
      await audit(context, 'notification_center_template_reset', input.eventId).run()
      return { template: { ...template } }
    } catch (error) {
      if (error instanceof TemplateValidationError) throw apiError(404, 'TEMPLATE_SEED_NOT_FOUND', '没有可重置的种子版本')
      throw error
    }
  },
})

export const centerDeliveriesList = defineAdminAction({
  id: 'notification_center_deliveries_list', title: '查看通知投递记录', description: '服务端分页查询投递任务，可按状态、渠道、事件筛选',
  permission: 'notifications.read', risk: 'read', retry: 'safe',
  input: z.strictObject({
    page: pageInput, pageSize: pageSizeInput,
    status: z.enum(['queued', 'processing', 'sent', 'retry_wait', 'failed', 'skipped', 'cancelled']).optional(),
    channelId: channelIdParam.optional(),
    eventId: eventIdParam.optional(),
  }),
  output: z.strictObject({
    items: z.array(z.looseObject({})), total: z.number(), page: z.number(), pageSize: z.number(),
  }),
  async handler(context, input) {
    // Defense-in-depth: these queries span the whole notification center, so a
    // (currently unreachable) narrow user-scope grant must not read them.
    // Global grants ({"users":"all"}) are unaffected.
    requireGlobalScope(context.userScope)
    const db = context.env.DB
    const where = ["d.channel_id<>'inapp'"]
    const args: (string | number)[] = []
    if (input.status) { where.push('d.status=?'); args.push(input.status) }
    if (input.channelId) { where.push('d.channel_id=?'); args.push(input.channelId) }
    if (input.eventId) { where.push('e.event_key=?'); args.push(input.eventId) }
    const clause = `WHERE ${where.join(' AND ')}`
    const total = await db.prepare(`SELECT count(*) AS n FROM notification_deliveries d
      JOIN notifications n ON n.id=d.notification_id JOIN notification_events e ON e.id=n.event_id ${clause}`)
      .bind(...args).first<{ n: number }>()
    const { results } = await db.prepare(`SELECT d.id, d.channel_id, d.status, d.attempts, d.max_attempts,
      d.next_attempt_at, d.template_id, d.template_version, d.error, d.created_at, d.updated_at,
      n.id AS notification_id, n.recipient_id, e.event_key, e.idempotency_key
      FROM notification_deliveries d
      JOIN notifications n ON n.id=d.notification_id JOIN notification_events e ON e.id=n.event_id
      ${clause} ORDER BY d.created_at DESC, d.id DESC LIMIT ? OFFSET ?`)
      .bind(...args, input.pageSize, (input.page - 1) * input.pageSize).all<Record<string, unknown>>()
    return { items: results.map(row => ({ ...row })), total: total?.n ?? 0, page: input.page, pageSize: input.pageSize }
  },
})

export const centerDeliveryRetry = defineAdminAction({
  id: 'notification_center_delivery_retry', title: '重试通知投递', description: '将失败或取消的投递任务重新排队',
  permission: 'notifications.deliveries.retry', risk: 'write', retry: 'safe',
  input: z.strictObject({ id: z.string().min(1).max(64) }),
  output: z.strictObject({ ok: z.boolean() }),
  async handler(context, { id }) {
    requireGlobalScope(context.userScope)
    const changed = await retryDelivery(context.env.DB, id)
    if (!changed) throw deliveryNotFound()
    await audit(context, 'notification_center_delivery_retry', id).run()
    return { ok: true }
  },
})

export const centerProducerModesList = defineAdminAction({
  id: 'notification_center_producer_modes_list', title: '查看生产者切换状态',
  description: '列出每个事件×渠道的生产者模式（legacy/shadow/unified）与影子对比统计',
  permission: 'notifications.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}),
  output: z.strictObject({
    modes: z.array(z.strictObject({
      eventKey: z.string(), channelId: z.string(), mode: z.string(), updatedAt: z.string(),
      shadowTotal: z.number(), shadowMatched: z.number(), shadowMismatches: z.number(),
      lastDecisionAt: z.number().nullable(),
    })),
  }),
  async handler(context) {
    const modes = await listProducerModes(context.env.DB)
    return { modes: modes.filter(mode => mode.channelId !== 'inapp') }
  },
})

export const centerProducerModeUpdate = defineAdminAction({
  id: 'notification_center_producer_mode_update', title: '切换通知生产者模式',
  description: '按事件×渠道切换 legacy/shadow/unified；unified 要求渠道已启用；回滚即切回 shadow 或 legacy',
  permission: 'notifications.producers.write', risk: 'write', retry: 'safe',
  input: z.strictObject({
    eventKey: eventIdParam, channelId: channelIdParam,
    mode: z.enum(producerModes as [ProducerMode, ...ProducerMode[]]),
  }),
  output: z.strictObject({ eventKey: z.string(), channelId: z.string(), mode: z.string() }),
  async handler(context, input) {
    requireEvent(input.eventKey)
    requireChannel(input.channelId)
    const channel = await context.env.DB.prepare('SELECT enabled FROM notification_channels WHERE id=?')
      .bind(input.channelId).first<{ enabled: number }>()
    if (!channel) throw channelNotFound()
    // Switching the real sender to the unified pipeline requires an enabled
    // channel; otherwise mail would silently stop. Rollback (shadow/legacy)
    // is always allowed.
    if (input.mode === 'unified' && !channel.enabled) {
      throw apiError(409, 'CHANNEL_DISABLED', '渠道未启用，不能切换到 unified')
    }
    await context.env.DB.batch([
      audit(context, 'notification_center_producer_mode_update', input.eventKey),
      context.env.DB.prepare(`INSERT INTO notification_producer_modes (event_key, channel_id, mode, updated_at)
        VALUES (?,?,?,?)
        ON CONFLICT(event_key, channel_id) DO UPDATE SET mode=excluded.mode, updated_at=excluded.updated_at`)
        .bind(input.eventKey, input.channelId, input.mode, new Date().toISOString()),
    ])
    const mode = await readProducerMode(context.env.DB, input.eventKey, input.channelId)
    return { eventKey: input.eventKey, channelId: input.channelId, mode }
  },
})

export const centerTelegramWebhookRegister = defineAdminAction({
  id: 'notification_center_telegram_webhook_register',
  title: '注册 Telegram Webhook',
  description: '用已配置的 Bot Token 调用 setWebhook，把服务端按已验证面板域名生成的固定 HTTPS 回调地址注册到 Telegram；secret 走 Worker secret 引用，不落库不进日志',
  // F03: webhook registration is its own permission, split from channel
  // configuration (notifications.channels.write), so a delegate that may edit
  // channel settings cannot redirect the callback destination.
  permission: 'notifications.webhook.register', risk: 'write', retry: 'safe',
  input: z.strictObject({}),
  output: z.strictObject({ ok: z.boolean(), webhookUrl: z.string(), detail: z.string().nullable() }),
  async handler(context) {
    const row = await context.env.DB.prepare(`SELECT config, enabled FROM notification_channels WHERE id='telegram'`)
      .first<{ config: string; enabled: number }>()
    if (!row) throw channelNotFound()
    const config = parseTelegramConfig((() => { try { return JSON.parse(row.config || '{}') } catch { return {} } })())
    const token = resolveTelegramBotToken(context.env, config)
    const secret = resolveTelegramWebhookSecret(context.env, config)
    if (!token || !secret) {
      throw apiError(409, 'CHANNEL_UNCONFIGURED', '请先完成 Telegram 渠道配置（Bot Token 与 Webhook Secret 的 Worker secret 均已设置）')
    }
    // The callback address is generated server-side from the verified panel
    // domain and a fixed HTTPS path; it is never taken from caller input.
    // N09: the destination domain must be verified now and freshly; a failed
    // re-check (verification_status='failed') or a stale verified_at blocks
    // re-registration here, so updates and the secret header can no longer be
    // re-pointed at a formerly verified domain.
    const webhookUrl = await resolveTelegramWebhookUrl(context.env.DB)
    if (!webhookUrl) {
      throw apiError(409, 'PANEL_DOMAIN_UNVERIFIED', '面板域名须当前验证通过且未过期，请重新验证并启用后再注册 Webhook')
    }
    // Both secrets are passed to Telegram over HTTPS only; neither is stored,
    // logged or returned.
    const result = await callTelegramBotApi(token, 'setWebhook', {
      url: webhookUrl,
      secret_token: secret,
      allowed_updates: ['message'],
      drop_pending_updates: false,
    })
    if (result.httpStatus === 200 && result.data?.ok === true) {
      await audit(context, 'notification_center_telegram_webhook_register', 'telegram').run()
      return { ok: true, webhookUrl, detail: null }
    }
    return { ok: false, webhookUrl, detail: result.data?.description ?? `setWebhook failed (http ${result.httpStatus})` }
  },
})

export const centerShadowMismatches = defineAdminAction({
  id: 'notification_center_shadow_mismatches_list', title: '查看影子对比分歧',
  description: '列出最近的新旧策略决策分歧记录，供切换前人工复核',
  permission: 'notifications.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}),
  output: z.strictObject({
    mismatches: z.array(z.strictObject({
      occurrenceKey: z.string(), eventKey: z.string(), recipientId: z.string(), channelId: z.string(),
      legacyDecision: z.string(), legacyReason: z.string().nullable(),
      unifiedDecision: z.string(), unifiedReason: z.string().nullable(), createdAt: z.number(),
    })),
  }),
  async handler(context) {
    const mismatches = await listRecentShadowMismatches(context.env.DB)
    return { mismatches: mismatches.filter(row => row.channelId !== 'inapp') }
  },
})
