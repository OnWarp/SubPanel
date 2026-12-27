import './events.js'
import './providers.js'
import { Hono } from 'hono'
import { z } from 'zod'
import { executeWebAction } from '../../admin/actions/web.js'
import { requireAuth } from '../../accounts/auth.js'
import type { AppEnv } from '../../app-env.js'
import { apiError } from '../../platform/api-error.js'
import { readJson } from '../../platform/http.js'
import { getNotificationEvent, listChannelProviders, listNotificationEvents } from './registry.js'
import { defaultPolicyPriority, readAdminPolicy, readUserPreference } from './policy.js'
import { NOTIFICATION_LOCALES, readUserLocale, saveUserLocale } from './locales.js'
import {
  centerChannelTest, centerChannelUpdate, centerChannelsList, centerDeliveriesList, centerDeliveryRetry,
  centerEventsList, centerPoliciesList, centerPoliciesUpdate, centerProducerModeUpdate, centerProducerModesList,
  centerShadowMismatches, centerTelegramWebhookRegister, centerTemplatePreview, centerTemplateReset,
  centerTemplatesList, centerTemplateUpdate,
} from '../center-admin-actions.js'
import { getTelegramBinding, issueBindToken, readTelegramBindingConfig, unbindTelegram } from '../telegram-binding.js'

// HTTP surface of the unified notification center (P1). Admin routes sit
// under /api/admin/notifications and execute through the shared Admin Action
// Registry; user routes sit under /api/me/notifications and only ever touch
// the caller's own preferences and inbox.

const root = '/api/admin/notifications'

export function createNotificationCenterRoutes() {
  const routes = new Hono<AppEnv>()
  routes.get(`${root}/events`, async c => c.json(await executeWebAction(c, centerEventsList, {})))
  routes.get(`${root}/policies`, async c => c.json(await executeWebAction(c, centerPoliciesList, {})))
  // Old four-mode values (opt_in/opt_out or a `mode` key) fail validation
  // with 400 — the three-priority contract is strict.
  routes.patch(`${root}/policies`, async c => c.json(await executeWebAction(c, centerPoliciesUpdate, await readJson(c, z.strictObject({
    eventId: z.string().min(1).max(128), channelId: z.string().min(1).max(64),
    priority: z.enum(['required', 'optional', 'disabled']),
  }), 400))))
  routes.get(`${root}/channels`, async c => c.json(await executeWebAction(c, centerChannelsList, {})))
  routes.patch(`${root}/channels/:id`, async c => c.json(await executeWebAction(c, centerChannelUpdate, {
    ...await readJson(c, z.strictObject({
      enabled: z.boolean().optional(), config: z.record(z.string(), z.unknown()).optional(),
    })), id: c.req.param('id'),
  })))
  routes.post(`${root}/channels/:id/test`, async c => c.json(await executeWebAction(c, centerChannelTest, {
    ...await readJson(c, z.strictObject({ address: z.string().min(1).max(512) })), id: c.req.param('id'),
  })))
  routes.get(`${root}/templates/:eventId`, async c => c.json(await executeWebAction(c, centerTemplatesList, { eventId: c.req.param('eventId') })))
  routes.patch(`${root}/templates/:eventId`, async c => c.json(await executeWebAction(c, centerTemplateUpdate, {
    ...await readJson(c, z.strictObject({
      channelId: z.string().min(1).max(64).optional(), locale: z.string().min(2).max(20).optional(),
      subject: z.string().max(200).nullable().optional(), body: z.string().min(1).max(8000),
    })), eventId: c.req.param('eventId'),
  })))
  routes.post(`${root}/templates/:eventId/preview`, async c => c.json(await executeWebAction(c, centerTemplatePreview, {
    ...await readJson(c, z.strictObject({
      channelId: z.string().min(1).max(64).optional(), locale: z.string().min(2).max(20).optional(),
      subject: z.string().max(200).nullable().optional(), body: z.string().max(8000).optional(),
      values: z.record(z.string(), z.string()).optional(),
    })), eventId: c.req.param('eventId'),
  })))
  routes.post(`${root}/templates/:eventId/reset`, async c => c.json(await executeWebAction(c, centerTemplateReset, {
    ...await readJson(c, z.strictObject({
      channelId: z.string().min(1).max(64).optional(), locale: z.string().min(2).max(20).optional(),
    })), eventId: c.req.param('eventId'),
  })))
  routes.get(`${root}/deliveries`, async c => c.json(await executeWebAction(c, centerDeliveriesList, c.req.query())))
  routes.post(`${root}/deliveries/:id/retry`, async c => c.json(await executeWebAction(c, centerDeliveryRetry, { id: c.req.param('id') })))
  routes.get(`${root}/producer-modes`, async c => c.json(await executeWebAction(c, centerProducerModesList, {})))
  routes.patch(`${root}/producer-modes`, async c => c.json(await executeWebAction(c, centerProducerModeUpdate, await readJson(c, z.strictObject({
    eventKey: z.string().min(1).max(128), channelId: z.string().min(1).max(64),
    mode: z.enum(['legacy', 'shadow', 'unified']),
  })))))
  routes.get(`${root}/shadow/mismatches`, async c => c.json(await executeWebAction(c, centerShadowMismatches, {})))
  // F03: the webhook URL is derived server-side from the verified panel
  // domain; the web entry sends no address of its own.
  routes.post(`${root}/telegram/webhook`, async c => c.json(await executeWebAction(c, centerTelegramWebhookRegister, {})))
  return routes
}

// ---- user-facing API -------------------------------------------------------

const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
})

export function createNotificationUserRoutes() {
  const routes = new Hono<AppEnv>()
  routes.use('*', requireAuth)

  // Channel binding status for the caller (plan §6: shown above the matrix).
  // The inbox is keyed by user id and always available; external channels
  // resolve through notification_bindings with the account data as fallback.
  routes.get('/bindings', async c => {
    const db = c.env.DB
    const userId = c.get('principal').id
    const items: Array<{ channelId: string; title: string; bound: boolean; address: string | null; enabled: boolean }> = []
    for (const provider of listChannelProviders()) {
      let config: unknown = {}
      const channel = await db.prepare('SELECT config, enabled FROM notification_channels WHERE id=?')
        .bind(provider.id).first<{ config: string; enabled: number }>()
      try { config = JSON.parse(channel?.config || '{}') } catch { config = {} }
      const address = await provider.resolveRecipient(c.env, userId, config)
      items.push({
        channelId: provider.id, title: provider.title,
        bound: provider.id === 'inapp' ? true : Boolean(address),
        address: provider.id === 'inapp' ? null : address,
        enabled: provider.id === 'inapp' ? true : Boolean(channel?.enabled),
      })
    }
    return c.json({ items })
  })

  // Telegram binding (plan §10): the binding status is exposed both through
  // the generic /bindings list (via the provider's resolveRecipient) and this
  // dedicated endpoint, which the preference page uses for bind/unbind.
  routes.get('/telegram/binding', async c => {
    const [binding, config] = await Promise.all([
      getTelegramBinding(c.env.DB, c.get('principal').id),
      readTelegramBindingConfig(c.env.DB, c.env),
    ])
    return c.json({
      configured: config !== null,
      bound: Boolean(binding),
      chatId: binding?.chat_id ?? null,
      username: binding?.username ?? null,
      boundAt: binding?.bound_at ?? null,
    })
  })

  // Issue a short-lived, one-time bind token. The raw token is returned once
  // here and only its hash is stored; the deep link is built from the
  // configured Bot username when available.
  routes.post('/telegram/bind-token', async c => {
    const config = await readTelegramBindingConfig(c.env.DB, c.env)
    if (!config) throw apiError(409, 'TELEGRAM_BOT_NOT_CONFIGURED', '未配置 Telegram Bot')
    const issued = await issueBindToken(c.env.DB, c.get('principal').id)
    const url = config.username ? `https://t.me/${config.username}?start=${issued.token}` : null
    return c.json({ token: issued.token, expiresAt: issued.expiresAt, url })
  })

  // Unbind: removes the binding and cancels every pending Telegram delivery.
  routes.post('/telegram/unbind', async c => {
    const cancelled = await unbindTelegram(c.env.DB, c.get('principal').id)
    return c.json({ ok: true, cancelled })
  })

  // Notification locale preference for template resolution (plan §6).
  routes.get('/locale', async c => {
    const locale = await readUserLocale(c.env.DB, c.get('principal').id)
    return c.json({ locale: locale ?? 'zh-CN', options: NOTIFICATION_LOCALES })
  })

  routes.put('/locale', async c => {
    const body = await readJson(c, z.strictObject({ locale: z.enum(NOTIFICATION_LOCALES) }))
    await saveUserLocale(c.env.DB, c.get('principal').id, body.locale)
    return c.json({ ok: true, locale: body.locale })
  })

  // Preference matrix for the caller: business events whose audience covers
  // the user. `required` items are listed locked-on (the backend refuses the
  // write); `disabled` combinations are hidden entirely.
  routes.get('/preferences', async c => {
    const db = c.env.DB
    const userId = c.get('principal').id
    const items = []
    for (const event of listNotificationEvents()) {
      if (event.kind !== 'business') continue
      if (event.audience === 'admin') continue
      for (const channelId of event.supportedChannels) {
        // In-app is always on; there is no user switch for it.
        if (channelId === 'inapp') continue
        const priority = (await readAdminPolicy(db, event.id, channelId)) ?? defaultPolicyPriority(event)
        if (priority === 'disabled') continue
        const userMode = await readUserPreference(db, userId, event.id, channelId)
        items.push({
          eventId: event.id, title: event.title, channelId,
          priority, userMode,
          effective: priority === 'required' ? 'required' : userMode === 'opt_in' ? 'on' : 'off',
          canEdit: priority === 'optional',
        })
      }
    }
    return c.json({ items })
  })

  routes.put('/preferences', async c => {
    const body = await readJson(c, z.strictObject({
      eventId: z.string().min(1).max(128), channelId: z.string().min(1).max(64),
      mode: z.enum(['opt_in', 'opt_out']),
    }))
    const db = c.env.DB
    const userId = c.get('principal').id
    const event = getNotificationEvent(body.eventId)
    if (!event || event.kind !== 'business' || event.audience === 'admin' || !event.supportedChannels.includes(body.channelId)) {
      throw apiError(404, 'NOTIFICATION_EVENT_NOT_FOUND', '未找到通知事件')
    }
    if (body.channelId === 'inapp') throw apiError(409, 'POLICY_REQUIRED', '站内通知默认开启')
    const priority = (await readAdminPolicy(db, event.id, body.channelId)) ?? defaultPolicyPriority(event)
    if (priority === 'disabled') throw apiError(409, 'POLICY_DISABLED', '管理员已停用该通知，无法修改')
    if (priority === 'required') throw apiError(409, 'POLICY_REQUIRED', '该通知为必达，无需设置')
    await db.prepare(`INSERT INTO notification_preferences (user_id, event_id, channel_id, mode, updated_at)
      VALUES (?,?,?,?,?)
      ON CONFLICT(user_id, event_id, channel_id) DO UPDATE SET mode=excluded.mode, updated_at=excluded.updated_at`)
      .bind(userId, body.eventId, body.channelId, body.mode, new Date().toISOString()).run()
    return c.json({ ok: true, eventId: body.eventId, channelId: body.channelId, mode: body.mode })
  })

  // Inbox: only notifications whose in-app channel actually delivers (plan
  // §9 — an event enabled on external channels only never appears here).
  // The join keeps rows whose inapp delivery is queued, processing, sent or
  // retrying; admin-disabled combinations are cancelled and disappear.
  const inboxVisible = `EXISTS (SELECT 1 FROM notification_deliveries d
    WHERE d.notification_id=n.id AND d.channel_id='inapp'
      AND d.status IN ('queued','processing','sent','retry_wait'))`

  routes.get('/inbox', async c => {
    const query = pageQuery.parse(c.req.query())
    const read = c.req.query('read')
    const db = c.env.DB
    const userId = c.get('principal').id
    const readFilter = read === 'read' ? 'EXISTS' : 'NOT EXISTS'
    const where = read === 'read' || read === 'unread'
      ? `AND ${readFilter} (SELECT 1 FROM notification_read_states r WHERE r.notification_id=n.id AND r.user_id=n.recipient_id)`
      : ''
    const total = await db.prepare(`SELECT count(*) AS n FROM notifications n WHERE n.recipient_id=? AND ${inboxVisible} ${where}`)
      .bind(userId).first<{ n: number }>()
    const unread = await db.prepare(`SELECT count(*) AS n FROM notifications n WHERE n.recipient_id=? AND ${inboxVisible} AND NOT EXISTS
      (SELECT 1 FROM notification_read_states r WHERE r.notification_id=n.id AND r.user_id=n.recipient_id)`).bind(userId).first<{ n: number }>()
    const { results } = await db.prepare(`SELECT n.id, n.title, n.body, n.created_at, e.event_key,
      CASE WHEN r.notification_id IS NULL THEN 0 ELSE 1 END AS read
      FROM notifications n JOIN notification_events e ON e.id=n.event_id
      LEFT JOIN notification_read_states r ON r.notification_id=n.id AND r.user_id=n.recipient_id
      WHERE n.recipient_id=? AND ${inboxVisible} ${where} ORDER BY n.created_at DESC, n.id DESC LIMIT ? OFFSET ?`)
      .bind(userId, query.pageSize, (query.page - 1) * query.pageSize).all()
    return c.json({
      items: results.map(row => ({ ...row })), total: total?.n ?? 0, unreadCount: unread?.n ?? 0,
      page: query.page, pageSize: query.pageSize,
    })
  })

  routes.post('/:id/read', async c => {
    const userId = c.get('principal').id
    const result = await c.env.DB.prepare(`INSERT INTO notification_read_states (notification_id, user_id, read_at)
      SELECT n.id, ?, ? FROM notifications n WHERE n.id=? AND n.recipient_id=?
      ON CONFLICT(notification_id, user_id) DO UPDATE SET read_at=excluded.read_at`)
      .bind(userId, Date.now(), c.req.param('id'), userId).run()
    if (!result.meta.changes) throw apiError(404, 'NOTIFICATION_NOT_FOUND', '未找到通知')
    return c.json({ ok: true })
  })

  routes.post('/read-all', async c => {
    const userId = c.get('principal').id
    await c.env.DB.prepare(`INSERT INTO notification_read_states (notification_id, user_id, read_at)
      SELECT n.id, ?, ? FROM notifications n WHERE n.recipient_id=?
      ON CONFLICT(notification_id, user_id) DO UPDATE SET read_at=excluded.read_at`)
      .bind(userId, Date.now(), userId).run()
    return c.json({ ok: true })
  })

  return routes
}
