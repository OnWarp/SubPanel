import './events.js'
import './providers.js'
import { Hono } from 'hono'
import { z } from 'zod'
import { executeWebAction } from '../../admin/actions/web.js'
import { requireAuth } from '../../accounts/auth.js'
import type { AppEnv } from '../../app-env.js'
import { apiError } from '../../platform/api-error.js'
import { readJson } from '../../platform/http.js'
import { getNotificationEvent, listNotificationEvents } from './registry.js'
import { defaultPolicyMode, readAdminPolicy, readUserPreference } from './policy.js'
import {
  centerChannelTest, centerChannelUpdate, centerChannelsList, centerDeliveriesList, centerDeliveryRetry,
  centerEventsList, centerPoliciesList, centerPoliciesUpdate, centerTemplatePreview, centerTemplateReset,
  centerTemplatesList, centerTemplateUpdate,
} from '../center-admin-actions.js'

// HTTP surface of the unified notification center (P1). Admin routes sit
// under /api/admin/notifications and execute through the shared Admin Action
// Registry; user routes sit under /api/me/notifications and only ever touch
// the caller's own preferences and inbox.

const root = '/api/admin/notifications'

export function createNotificationCenterRoutes() {
  const routes = new Hono<AppEnv>()
  routes.get(`${root}/events`, async c => c.json(await executeWebAction(c, centerEventsList, {})))
  routes.get(`${root}/policies`, async c => c.json(await executeWebAction(c, centerPoliciesList, {})))
  routes.patch(`${root}/policies`, async c => c.json(await executeWebAction(c, centerPoliciesUpdate, await readJson(c, z.strictObject({
    eventId: z.string().min(1).max(128), channelId: z.string().min(1).max(64),
    mode: z.enum(['disabled', 'opt_in', 'opt_out', 'required']),
  })))))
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

  // Preference matrix for the caller: business events whose audience covers
  // the user. `canEdit` is false when the administrator disabled the combo —
  // the backend refuses the write as well.
  routes.get('/preferences', async c => {
    const db = c.env.DB
    const userId = c.get('principal').id
    const items = []
    for (const event of listNotificationEvents()) {
      if (event.kind !== 'business') continue
      if (event.audience === 'admin') continue
      for (const channelId of event.supportedChannels) {
        const adminMode = (await readAdminPolicy(db, event.id, channelId)) ?? defaultPolicyMode(event)
        const userMode = await readUserPreference(db, userId, event.id, channelId)
        items.push({
          eventId: event.id, title: event.title, channelId,
          adminMode, userMode, effective: adminMode === 'required' ? 'required'
            : adminMode === 'disabled' ? 'disabled'
            : adminMode === 'opt_in' ? (userMode === 'opt_in' ? 'on' : 'off')
            : userMode === 'opt_out' ? 'off' : 'on',
          canEdit: adminMode !== 'disabled',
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
    const adminMode = (await readAdminPolicy(db, event.id, body.channelId)) ?? defaultPolicyMode(event)
    if (adminMode === 'disabled') throw apiError(409, 'POLICY_DISABLED', '管理员已禁用该通知，无法修改')
    if (adminMode === 'required') throw apiError(409, 'POLICY_REQUIRED', '该通知为必达，无需设置')
    await db.prepare(`INSERT INTO notification_preferences (user_id, event_id, channel_id, mode, updated_at)
      VALUES (?,?,?,?,?)
      ON CONFLICT(user_id, event_id, channel_id) DO UPDATE SET mode=excluded.mode, updated_at=excluded.updated_at`)
      .bind(userId, body.eventId, body.channelId, body.mode, new Date().toISOString()).run()
    return c.json({ ok: true, eventId: body.eventId, channelId: body.channelId, mode: body.mode })
  })

  routes.get('/inbox', async c => {
    const query = pageQuery.parse(c.req.query())
    const read = c.req.query('read')
    const db = c.env.DB
    const userId = c.get('principal').id
    const where = read === 'read' || read === 'unread'
      ? `AND ${read === 'read' ? 'EXISTS' : 'NOT EXISTS'} (SELECT 1 FROM notification_read_states r WHERE r.notification_id=n.id AND r.user_id=n.recipient_id)`
      : ''
    const total = await db.prepare(`SELECT count(*) AS n FROM notifications n WHERE n.recipient_id=? ${where}`).bind(userId).first<{ n: number }>()
    const unread = await db.prepare(`SELECT count(*) AS n FROM notifications n WHERE n.recipient_id=? AND NOT EXISTS
      (SELECT 1 FROM notification_read_states r WHERE r.notification_id=n.id AND r.user_id=n.recipient_id)`).bind(userId).first<{ n: number }>()
    const { results } = await db.prepare(`SELECT n.id, n.title, n.body, n.created_at, e.event_key,
      CASE WHEN r.notification_id IS NULL THEN 0 ELSE 1 END AS read
      FROM notifications n JOIN notification_events e ON e.id=n.event_id
      LEFT JOIN notification_read_states r ON r.notification_id=n.id AND r.user_id=n.recipient_id
      WHERE n.recipient_id=? ${where} ORDER BY n.created_at DESC, n.id DESC LIMIT ? OFFSET ?`)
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
