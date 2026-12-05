import { z } from 'zod'
import { registerTestDelivery } from './test-delivery.js'
import { isNotificationEvent, notificationEvents, notificationRuleSchema, validNotificationRule } from '../../shared/notification-events.js'
import { defineAdminAction, type ActionContext } from '../admin/actions/registry.js'
import { auditStatement } from '../admin/audit.js'
import { getSetting, putSetting } from '../db/settings-repository.js'
import { apiError } from '../platform/api-error.js'
import { activePlanGuard, planAudit, requireGlobalScope, runIdempotent } from '../plans/admin-runtime.js'
import { planBatchAborted, requireInBatch } from '../plans/service.js'
import { connectionInput, targetInput } from './admin-schema.js'
import { connectionIsVerified, notificationSwitch } from './delivery.js'
import { credentialHash, resolveTelegramCredential, telegramChannel } from './telegram.js'

const missing = () => apiError(404, 'NOTIFICATION_NOT_FOUND', '未找到通知配置')
const changed = () => apiError(409, 'NOTIFICATION_CHANGED', '通知配置已更改，请刷新后重试')
const resultId = z.strictObject({ id: z.string() })
const ok = z.strictObject({ ok: z.boolean() })
const enabledInput = z.strictObject({ enabled: z.boolean() })
const key = z.string().min(1).max(128)
const object = z.looseObject({})

type Connection = {
  id: string; name: string; channel: string; secret_ref: string; version: number
  verified_at: number | null; credential_hash: string | null; bot_identity: string | null
}

type TargetView = {
  id: string; connection_id: string; name: string; address: string; enabled: number; address_version: number
  verified_at: number | null; verified_connection_version: number | null
  rule_count: number; last_status: string | null
}

function audit(context: ActionContext, action: string, id: string | null, conditional = false) {
  return auditStatement(context.env.DB, context.principal.id, action, 'notifications', id, planAudit(context), undefined, conditional)
}

async function update(context: ActionContext, action: string, id: string, statement: D1PreparedStatement, conflict = missing) {
  const before = activePlanGuard(context)
  const results = await context.env.DB.batch([...before, statement, audit(context, action, id, true)])
  if (!results[before.length].meta.changes) throw conflict()
  return { ok: true }
}

export const notificationsList = defineAdminAction({
  id: 'system_notifications_list', title: '查看通知配置', description: '读取通知渠道、目标、规则与近期投递状态',
  permission: 'notifications.read', risk: 'read', retry: 'safe',
  input: z.strictObject({}),
  output: z.strictObject({
    enabled: z.boolean(), connections: z.array(object), targets: z.array(object), rules: z.array(object),
    deliveries: z.array(object), events: object,
  }),
  async handler(context) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    const [enabled, connections, targets, rules, deliveries] = await Promise.all([
      getSetting(db, notificationSwitch),
      db.prepare('SELECT * FROM notification_connections ORDER BY name,id').all<Connection>(),
      db.prepare(`SELECT t.*,
        (SELECT count(*) FROM notification_rules r WHERE r.target_id=t.id AND r.enabled=1) AS rule_count,
        (SELECT status FROM notification_outbox o WHERE o.target_id=t.id ORDER BY id DESC LIMIT 1) AS last_status
        FROM notification_targets t ORDER BY t.name,t.id`).all<TargetView>(),
      db.prepare('SELECT * FROM notification_rules ORDER BY event_key').all<Record<string, unknown>>(),
      db.prepare(`SELECT id,target_id,event_key,status,created_at,delivered_at,attempts
        FROM notification_outbox ORDER BY id DESC LIMIT 100`).all<Record<string, unknown>>(),
    ])
    const publicConnections = await Promise.all(connections.results.map(async row => ({
      id: row.id, name: row.name, channel: row.channel, secret_ref: row.secret_ref, version: row.version,
      bot_identity: context.grantId ? null : row.bot_identity,
      verified: Boolean(row.verified_at && await connectionIsVerified(context.env, row)),
    })))
    return { enabled: enabled === 'true', connections: publicConnections,
      targets: targets.results.map(row => context.grantId ? { ...row, address: '••••••••' } : row),
      rules: rules.results, deliveries: deliveries.results, events: notificationEvents }
  },
})

export const notificationsSwitch = defineAdminAction({
  id: 'system_notifications_switch_update', title: '设置通知总开关', description: '启停业务通知，保留渠道和规则',
  permission: 'notifications.switch.write', risk: 'write', retry: 'safe', input: enabledInput, output: enabledInput,
  async handler(context, input) {
    requireGlobalScope(context.userScope)
    await putSetting(context.env.DB, notificationSwitch, input.enabled, new Date().toISOString(), [
      ...activePlanGuard(context), audit(context, 'system_notifications_switch_update', null),
    ])
    return input
  },
})

export const connectionsCreate = defineAdminAction({
  id: 'system_notifications_connections_create', title: '创建通知连接', description: '使用已配置的 Telegram Secret 引用创建连接',
  permission: 'notifications.connections.write', risk: 'write', retry: 'idempotency_key',
  input: connectionInput.extend({ key }), output: resultId,
  async handler(context, { key, ...input }) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    return runIdempotent(context, 'system_notifications_connections_create', key, input, resultId, async insert => {
      const id = crypto.randomUUID()
      await db.batch([
        ...activePlanGuard(context), ...insert({ id }),
        db.prepare("INSERT INTO notification_connections(id,channel,name,secret_ref) VALUES (?,'telegram',?,?)")
          .bind(id, input.name, input.secret_ref),
        audit(context, 'system_notifications_connections_create', id),
      ])
      return { id }
    })
  },
})

export const connectionsUpdate = defineAdminAction({
  id: 'system_notifications_connections_update', title: '更新通知连接', description: '替换密钥引用后，原连接验证失效',
  permission: 'notifications.connections.write', risk: 'write', retry: 'safe',
  input: connectionInput.extend({ id: z.string() }), output: ok,
  async handler(context, { id, name, secret_ref: reference }) {
    requireGlobalScope(context.userScope)
    const statement = context.env.DB.prepare(`UPDATE notification_connections SET name=?, secret_ref=?,
      version=version+(secret_ref<>?), verified_at=CASE WHEN secret_ref=? THEN verified_at END,
      credential_hash=CASE WHEN secret_ref=? THEN credential_hash END,
      bot_identity=CASE WHEN secret_ref=? THEN bot_identity END WHERE id=?`)
      .bind(name, reference, reference, reference, reference, reference, id)
    return update(context, 'system_notifications_connections_update', id, statement)
  },
})

export const connectionsVerify = defineAdminAction({
  id: 'system_notifications_connections_verify_create', title: '验证通知连接', description: '检查已登记 Telegram Bot 身份',
  permission: 'notifications.connections.verify', risk: 'write', retry: 'safe',
  input: z.strictObject({ id: z.string() }), output: ok,
  async handler(context, { id }) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    const row = await db.prepare('SELECT * FROM notification_connections WHERE id=?').bind(id).first<Connection>()
    if (!row) throw missing()
    const credential = resolveTelegramCredential(context.env, row.secret_ref)
    const identity = credential && await telegramChannel().validateConnection(credential)
    if (!credential || !identity) throw apiError(422, 'NOTIFICATION_BOT_FAILED', 'Telegram Bot 验证失败')
    const hash = await credentialHash(credential)
    const statement = db.prepare(`UPDATE notification_connections
      SET verified_at=?, credential_hash=?, bot_identity=?, version=version+(credential_hash IS NOT NULL AND credential_hash<>?)
      WHERE id=? AND version=? AND credential_hash IS ?`).bind(Date.now(), hash, identity, hash, id, row.version, row.credential_hash)
    return update(context, 'system_notifications_connections_verify_create', id, statement, changed)
  },
})

export const targetsCreate = defineAdminAction({
  id: 'system_notifications_targets_create', title: '创建通知目标', description: '创建待验证且停用的通知目标',
  permission: 'notifications.targets.write', risk: 'write', retry: 'idempotency_key',
  input: targetInput.extend({ key }), output: resultId,
  async handler(context, { key, ...input }) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    try {
      return await runIdempotent(context, 'system_notifications_targets_create', key, input, resultId, async insert => {
        const id = crypto.randomUUID()
        await db.batch([
          ...activePlanGuard(context), ...insert({ id }),
          db.prepare(`INSERT INTO notification_targets(id,connection_id,name,address)
            SELECT ?,id,?,? FROM notification_connections WHERE id=?`).bind(id, input.name, input.address, input.connection_id),
          requireInBatch(db, 'changes()=1'), audit(context, 'system_notifications_targets_create', id),
        ])
        return { id }
      })
    } catch (error) {
      if (planBatchAborted(error) && !await db.prepare('SELECT 1 FROM notification_connections WHERE id=?').bind(input.connection_id).first()) throw missing()
      throw error
    }
  },
})

export const targetsUpdate = defineAdminAction({
  id: 'system_notifications_targets_update', title: '更新通知目标', description: '修改地址或连接后，原目标验证失效',
  permission: 'notifications.targets.write', risk: 'write', retry: 'safe',
  input: targetInput.extend({ id: z.string() }), output: ok,
  async handler(context, { id, ...input }) {
    requireGlobalScope(context.userScope)
    const statement = context.env.DB.prepare(`UPDATE notification_targets SET name=?, enabled=?,
      address_version=address_version+(address<>? OR connection_id<>?),
      verified_at=CASE WHEN address=? AND connection_id=? THEN verified_at END,
      verified_connection_version=CASE WHEN address=? AND connection_id=? THEN verified_connection_version END,
      address=?, connection_id=?
      WHERE id=? AND EXISTS (SELECT 1 FROM notification_connections WHERE id=?)`)
      .bind(input.name, +input.enabled, input.address, input.connection_id, input.address, input.connection_id,
        input.address, input.connection_id, input.address, input.connection_id, id, input.connection_id)
    return update(context, 'system_notifications_targets_update', id, statement)
  },
})

export const targetsRulesUpdate = defineAdminAction({
  id: 'system_notifications_targets_rules_update', title: '设置通知规则', description: '设置事件筛选、通知方式和模板',
  permission: 'notifications.rules.write', risk: 'write', retry: 'safe',
  input: z.strictObject({ ...notificationRuleSchema.shape, id: z.string(), event: z.string() }), output: ok,
  async handler(context, { id, event, ...rule }) {
    requireGlobalScope(context.userScope)
    if (!isNotificationEvent(event)) throw missing()
    if (!validNotificationRule(event, rule)) throw apiError(422, 'NOTIFICATION_RULE_INVALID', '筛选、发送方式或模板无效')
    const statement = context.env.DB.prepare(`INSERT INTO notification_rules
      (target_id,event_key,outcome,mode,interval_minutes,time_zone,template,enabled)
      SELECT id,?,?,?,?,?,?,? FROM notification_targets WHERE id=?
      ON CONFLICT(target_id,event_key) DO UPDATE SET outcome=excluded.outcome,mode=excluded.mode,
      interval_minutes=excluded.interval_minutes,time_zone=excluded.time_zone,template=excluded.template,enabled=excluded.enabled`)
      .bind(event, rule.outcome, rule.mode, rule.interval_minutes, rule.time_zone, rule.template, +rule.enabled, id)
    return update(context, 'system_notifications_targets_rules_update', id, statement)
  },
})

export const targetVerifyOrTest = defineAdminAction({
  id: 'notification_target_verify_or_test', title: '验证或测试通知目标',
  description: '验证登记的目标，或使用幂等键发送一条测试消息。未知结果须核对。',
  permission: 'notifications.targets.verify_or_test', risk: 'write', retry: 'idempotency_key',
  input: z.strictObject({ id: z.string(), action: z.enum(['verify', 'test']), key: key.optional() }),
  output: z.strictObject({
    ok: z.boolean(), id: z.uuid().optional(), status: z.enum(['sent', 'failed', 'needs_review']).optional(),
    provider: z.enum(['smtp', 'resend', 'telegram']).nullable().optional(),
  }),
  async handler(context, { id, action, key }) {
    requireGlobalScope(context.userScope)
    const { DB: db } = context.env
    const row = await db.prepare(`SELECT t.*,c.version,c.secret_ref,c.credential_hash
      FROM notification_targets t JOIN notification_connections c ON c.id=t.connection_id WHERE t.id=?`)
      .bind(id).first<TargetView & Pick<Connection, 'version' | 'secret_ref' | 'credential_hash'>>()
    if (!row) throw missing()
    const unverified = () => apiError(409, 'NOTIFICATION_UNVERIFIED', '请先验证当前配置')
    const credential = await connectionIsVerified(context.env, row)
    if (!credential) throw unverified()
    const channel = telegramChannel()
    if (action === 'test') {
      if (!key) throw apiError(400, 'VALIDATION_FAILED', '测试发送需要重试键')
      if (!row.verified_at || row.verified_connection_version !== row.version) throw unverified()
      return registerTestDelivery(context, 'notification_target_verify_or_test', key, { id, action },
        async () => {
          const sent = await channel.send(credential, row.address, 'SubPanel 通知测试')
          return { ok: sent, status: sent ? 'sent' : 'needs_review', provider: 'telegram' }
        }, [requireInBatch(db, `EXISTS (SELECT 1 FROM notification_targets t
          JOIN notification_connections c ON c.id=t.connection_id WHERE t.id=? AND t.address_version=?
          AND c.version=? AND c.credential_hash=? AND t.verified_at IS NOT NULL AND t.verified_connection_version=c.version)`,
        id, row.address_version, row.version, row.credential_hash)])
    }
    if (!await channel.validateTarget(credential, row.address)) {
      throw apiError(422, 'NOTIFICATION_TARGET_FAILED', 'Telegram 聊天验证失败')
    }
    const statement = db.prepare(`UPDATE notification_targets SET verified_at=?, verified_connection_version=?
      WHERE id=? AND address_version=? AND EXISTS
        (SELECT 1 FROM notification_connections WHERE id=notification_targets.connection_id AND version=? AND credential_hash=?)`)
      .bind(Date.now(), row.version, id, row.address_version, row.version, row.credential_hash)
    return update(context, 'notification_targets_verify', id, statement, changed)
  },
})
