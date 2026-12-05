import { Hono } from 'hono'
import { z } from 'zod'
import { isNotificationEvent, notificationRuleSchema } from '../../shared/notification-events.js'
import { executeWebAction } from '../admin/actions/web.js'
import type { AppEnv } from '../app-env.js'
import { apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'
import { connectionInput, targetInput } from './admin-schema.js'
import { connectionsCreate, connectionsUpdate, connectionsVerify, notificationsList, notificationsSwitch,
  targetVerifyOrTest, targetsCreate, targetsRulesUpdate, targetsUpdate } from './admin-actions.js'

const root = '/system/notifications'
const missing = () => apiError(404, 'NOTIFICATION_NOT_FOUND', '未找到通知配置')

export function createNotificationRoutes() {
  const routes = new Hono<AppEnv>()
  routes.get(root, async c => c.json(await executeWebAction(c, notificationsList, {})))
  routes.put(root + '/switch', async c =>
    c.json(await executeWebAction(c, notificationsSwitch, await readJson(c, z.strictObject({ enabled: z.boolean() })))))
  routes.post(root + '/connections', async c =>
    c.json(await executeWebAction(c, connectionsCreate, { ...await readJson(c, connectionInput), key: crypto.randomUUID() }), 201))
  routes.put(root + '/connections/:id', async c =>
    c.json(await executeWebAction(c, connectionsUpdate, { ...await readJson(c, connectionInput), id: c.req.param('id') })))
  routes.post(root + '/connections/:id/verify', async c =>
    c.json(await executeWebAction(c, connectionsVerify, { id: c.req.param('id') })))
  routes.post(root + '/targets', async c =>
    c.json(await executeWebAction(c, targetsCreate, { ...await readJson(c, targetInput), key: crypto.randomUUID() }), 201))
  routes.put(root + '/targets/:id', async c =>
    c.json(await executeWebAction(c, targetsUpdate, { ...await readJson(c, targetInput), id: c.req.param('id') })))

  routes.post(root + '/targets/:id/:action{verify|test}', async c => {
    const result = await executeWebAction(c, targetVerifyOrTest, {
      id: c.req.param('id'), action: c.req.param('action'), key: crypto.randomUUID(),
    })
    if (!result.ok) throw apiError(422, 'NOTIFICATION_TEST_FAILED', 'Telegram 测试消息发送失败')
    return c.json({ ok: true })
  })

  routes.put(root + '/targets/:id/rules/:event', async c => {
    const event = c.req.param('event')
    if (!event || !isNotificationEvent(event)) throw missing()
    const rule = await readJson(c, notificationRuleSchema)
    return c.json(await executeWebAction(c, targetsRulesUpdate, { ...rule, id: c.req.param('id'), event }))
  })
  return routes
}
