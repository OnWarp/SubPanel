import { Hono } from 'hono'
import { z } from 'zod'
import { isNotificationEvent, notificationEvents, notificationRuleSchema, validNotificationRule } from '../../shared/notification-events.js'
import type { AppEnv } from '../app-env.js'
import { getSetting, putSetting } from '../db/settings-repository.js'
import { apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'
import { connectionIsVerified, notificationSwitch } from './delivery.js'
import { credentialHash, resolveTelegramCredential, secretReference, telegramChannel } from './telegram.js'

const root = '/system/notifications'
const name = z.string().trim().min(1).max(100)
const connectionInput = z.strictObject({ name, secret_ref: z.string().regex(secretReference) })
const targetInput = z.strictObject({
  name,
  connection_id: z.uuid(),
  address: z.string().trim().regex(/^-?[1-9][0-9]{0,15}$/u),
  enabled: z.boolean().default(false),
})
const testMessage = 'SubPanel 通知测试'
const missing = () => apiError(404, 'NOTIFICATION_NOT_FOUND', '未找到通知配置')
const changed = () => apiError(409, 'NOTIFICATION_CHANGED', '通知配置已更改，请刷新后重试')
const unverified = () => apiError(409, 'NOTIFICATION_UNVERIFIED', '请先验证当前配置')

type Connection = {
  id: string; name: string; channel: string; secret_ref: string; version: number
  verified_at: number | null; credential_hash: string | null; bot_identity: string | null
}
type Target = {
  id: string; connection_id: string; name: string; address: string; enabled: number; address_version: number
  verified_at: number | null; verified_connection_version: number | null
}

export function createNotificationRoutes(channel = telegramChannel()) {
  const routes = new Hono<AppEnv>()

  routes.get(root, async c => {
    const db = c.env.DB
    const [enabled, connections, targets, rules, deliveries] = await Promise.all([
      getSetting(db, notificationSwitch),
      db.prepare('SELECT * FROM notification_connections ORDER BY name, id').all<Connection>(),
      db.prepare(`SELECT t.*,
        (SELECT count(*) FROM notification_rules r WHERE r.target_id=t.id AND r.enabled=1) AS rule_count,
        (SELECT status FROM notification_outbox o WHERE o.target_id=t.id ORDER BY id DESC LIMIT 1) AS last_status
        FROM notification_targets t ORDER BY t.name,t.id`).all<Target & { rule_count: number; last_status: string | null }>(),
      db.prepare('SELECT * FROM notification_rules ORDER BY event_key').all(),
      db.prepare(`SELECT id,target_id,event_key,status,created_at,delivered_at,attempts
        FROM notification_outbox ORDER BY id DESC LIMIT 100`).all(),
    ])
    const publicConnections = await Promise.all(connections.results.map(async row => ({
      id: row.id, name: row.name, channel: row.channel, secret_ref: row.secret_ref, version: row.version,
      bot_identity: row.bot_identity, verified: Boolean(row.verified_at && await connectionIsVerified(c.env, row)),
    })))
    return c.json({ enabled: enabled === 'true', connections: publicConnections,
      targets: targets.results, rules: rules.results, deliveries: deliveries.results, events: notificationEvents })
  })

  routes.put(root + '/switch', async c => {
    const input = await readJson(c, z.strictObject({ enabled: z.boolean() }))
    await putSetting(c.env.DB, notificationSwitch, input.enabled)
    return c.json(input)
  })

  routes.post(root + '/connections', async c => {
    const input = await readJson(c, connectionInput)
    const id = crypto.randomUUID()
    await c.env.DB.prepare("INSERT INTO notification_connections(id,channel,name,secret_ref) VALUES (?,'telegram',?,?)")
      .bind(id, input.name, input.secret_ref).run()
    return c.json({ id }, 201)
  })

  routes.put(root + '/connections/:id', async c => {
    const input = await readJson(c, connectionInput)
    const result = await c.env.DB.prepare(`UPDATE notification_connections SET name=?, secret_ref=?,
      version=version+(secret_ref<>?), verified_at=CASE WHEN secret_ref=? THEN verified_at END,
      credential_hash=CASE WHEN secret_ref=? THEN credential_hash END,
      bot_identity=CASE WHEN secret_ref=? THEN bot_identity END WHERE id=?`)
      .bind(input.name, input.secret_ref, input.secret_ref, input.secret_ref, input.secret_ref, input.secret_ref, c.req.param('id')).run()
    if (!result.meta.changes) throw missing()
    return c.json({ ok: true })
  })

  routes.post(root + '/connections/:id/verify', async c => {
    const db = c.env.DB
    const row = await db.prepare('SELECT * FROM notification_connections WHERE id=?').bind(c.req.param('id')).first<Connection>()
    if (!row) throw missing()
    const credential = resolveTelegramCredential(c.env, row.secret_ref)
    const identity = credential && await channel.validateConnection(credential)
    if (!credential || !identity) throw apiError(422, 'NOTIFICATION_BOT_FAILED', 'Telegram Bot 验证失败')
    const hash = await credentialHash(credential)
    const result = await db.prepare(`UPDATE notification_connections
      SET verified_at=?, credential_hash=?, bot_identity=?, version=version+(credential_hash IS NOT NULL AND credential_hash<>?)
      WHERE id=? AND version=? AND credential_hash IS ?`)
      .bind(Date.now(), hash, identity, hash, row.id, row.version, row.credential_hash).run()
    if (!result.meta.changes) throw changed()
    return c.json({ ok: true })
  })

  routes.post(root + '/targets', async c => {
    const input = await readJson(c, targetInput)
    const id = crypto.randomUUID()
    const result = await c.env.DB.prepare(`INSERT INTO notification_targets(id,connection_id,name,address)
      SELECT ?,id,?,? FROM notification_connections WHERE id=?`).bind(id, input.name, input.address, input.connection_id).run()
    if (!result.meta.changes) throw missing()
    return c.json({ id }, 201)
  })

  routes.put(root + '/targets/:id', async c => {
    const input = await readJson(c, targetInput)
    const result = await c.env.DB.prepare(`UPDATE notification_targets SET name=?, enabled=?,
      address_version=address_version+(address<>? OR connection_id<>?),
      verified_at=CASE WHEN address=? AND connection_id=? THEN verified_at END,
      verified_connection_version=CASE WHEN address=? AND connection_id=? THEN verified_connection_version END,
      address=?, connection_id=?
      WHERE id=? AND EXISTS (SELECT 1 FROM notification_connections WHERE id=?)`)
      .bind(input.name, +input.enabled, input.address, input.connection_id, input.address, input.connection_id,
        input.address, input.connection_id, input.address, input.connection_id, c.req.param('id'), input.connection_id).run()
    if (!result.meta.changes) throw missing()
    return c.json({ ok: true })
  })

  routes.post(root + '/targets/:id/:action{verify|test}', async c => {
    const db = c.env.DB
    const row = await db.prepare(`SELECT t.*, c.version, c.secret_ref, c.credential_hash
      FROM notification_targets t JOIN notification_connections c ON c.id=t.connection_id WHERE t.id=?`)
      .bind(c.req.param('id')).first<Target & Pick<Connection, 'version' | 'secret_ref' | 'credential_hash'>>()
    if (!row) throw missing()
    const credential = await connectionIsVerified(c.env, row)
    if (!credential) throw unverified()
    if (c.req.param('action') === 'test') {
      if (!row.verified_at || row.verified_connection_version !== row.version) throw unverified()
      if (!await channel.send(credential, row.address, testMessage)) {
        throw apiError(422, 'NOTIFICATION_TEST_FAILED', 'Telegram 测试消息发送失败')
      }
      return c.json({ ok: true })
    }
    if (!await channel.validateTarget(credential, row.address)) {
      throw apiError(422, 'NOTIFICATION_TARGET_FAILED', 'Telegram 聊天验证失败')
    }
    const result = await db.prepare(`UPDATE notification_targets SET verified_at=?, verified_connection_version=?
      WHERE id=? AND address_version=? AND EXISTS
        (SELECT 1 FROM notification_connections WHERE id=notification_targets.connection_id AND version=? AND credential_hash=?)`)
      .bind(Date.now(), row.version, row.id, row.address_version, row.version, row.credential_hash).run()
    if (!result.meta.changes) throw changed()
    return c.json({ ok: true })
  })

  routes.put(root + '/targets/:id/rules/:event', async c => {
    const key = c.req.param('event')
    if (!key || !isNotificationEvent(key)) throw missing()
    const rule = await readJson(c, notificationRuleSchema)
    if (!validNotificationRule(key, rule)) throw apiError(422, 'NOTIFICATION_RULE_INVALID', '筛选、发送方式或模板无效')
    const result = await c.env.DB.prepare(`INSERT INTO notification_rules
      (target_id,event_key,outcome,mode,interval_minutes,time_zone,template,enabled)
      SELECT id,?,?,?,?,?,?,? FROM notification_targets WHERE id=?
      ON CONFLICT(target_id,event_key) DO UPDATE SET outcome=excluded.outcome,mode=excluded.mode,
      interval_minutes=excluded.interval_minutes,time_zone=excluded.time_zone,template=excluded.template,enabled=excluded.enabled`)
      .bind(key, rule.outcome, rule.mode, rule.interval_minutes, rule.time_zone, rule.template, +rule.enabled, c.req.param('id')).run()
    if (!result.meta.changes) throw missing()
    return c.json({ ok: true })
  })

  return routes
}
