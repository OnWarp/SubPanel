import type { Context } from 'hono'
import type { AppEnv } from '../app-env.js'
import { readSettingMap } from '../db/module-switch.js'

import { deliverNotifications, enqueueNotification } from '../notifications/delivery.js'
import { deliverUserMail, enqueueUserMail } from '../notifications/user-mail.js'
import { processNotificationDeliveries } from '../notifications/core/delivery.js'

export const activitySettings = {
  activity_log_enabled: true,
  activity_log_collect_ip: false,
}

export async function readActivitySettings(db: D1Database) {
  const values = await readSettingMap(db, Object.keys(activitySettings))
  return {
    activity_log_enabled: (values.get('activity_log_enabled') ?? activitySettings.activity_log_enabled) === true,
    activity_log_collect_ip: (values.get('activity_log_collect_ip') ?? activitySettings.activity_log_collect_ip) === true,
  }
}

export const activityTypes = {
  subscription: ['subscription.fetch'],
  account: ['user.login', 'admin.login', 'user.registered'],
  management: ['plan.created', 'user_plan.assigned', 'user_plan.redeemed', 'user_plan.revoked'],
} as const

export const subscriptionTypes = ['aggregate', 'package', 'member'] as const
export const outcomes = ['success', 'returned', 'empty', 'not_modified', 'denied', 'failed'] as const

type SubscriptionDetails = {
  subscriptionType: typeof subscriptionTypes[number]
  memberId?: string
  requestedFormat?: string
  clientVersion?: string
  system?: string
  region?: string
  city?: string
  network?: string
  asn?: number
  sourceTrust: 'cloudflare' | 'unknown'
  artifactSource?: 'builtin' | 'custom_template' | 'unknown'
  nodeCount?: number
  expiresAt?: number | null
  planCount?: number
  planName?: string
  planNames?: string[]
  bodyTransferred?: boolean
  reason?: 'no_effective_plan' | 'no_nodes' | 'expired' | 'revoked' | 'rate_limited' | 'invalid_format' | 'unavailable' | 'render_failed'
}
type AccountType = typeof activityTypes.account[number]
type ManagementType = typeof activityTypes.management[number]
type Event = {
  subjectUserId?: string
  actorId?: string
  actorType: 'user' | 'admin' | 'anonymous'
  resourceType?: 'plan' | 'user_plan' | 'subscription'
  resourceId?: string
} & (
  { type: 'subscription.fetch'; outcome: Exclude<typeof outcomes[number], 'success'>; details: SubscriptionDetails;
    httpStatus: number; outputFormat?: string; clientName: string; countryCode?: string }
  | { type: AccountType; details?: { registrationMethod: 'invite' | 'email' } }
  | { type: ManagementType; details: { planName?: string; expiresAt?: number | null } }
)

export type ActivityEvent = Event
export type ActivityRecorder = (event: Event) => void
export const activityRecorder = (c: Context<AppEnv>): ActivityRecorder => event => recordActivity(c, event)
type EventContext = { id: string; traceId: string; occurredAt: number; host?: string; ip?: string }
const traces = new WeakMap<Request, string>()

export function activityContext(traceId: string = crypto.randomUUID()): EventContext {
  return { id: crypto.randomUUID(), traceId, occurredAt: Date.now() }
}

export function requestActivity(c: Context<AppEnv>): EventContext {
  const request = c.req.raw
  const event = activityContext(traces.get(request))
  traces.set(request, event.traceId)
  const ip = c.req.header('CF-Connecting-IP')
  return { ...event, host: new URL(c.req.url).hostname,
    ip: ip && ip.length <= 45 && /^(?:\d{1,3}(?:\.\d{1,3}){3}|[\da-f:.]*:[\da-f:.]+)$/iu.test(ip) ? ip : undefined }
}

export function recordActivity(c: Context<AppEnv>, event: Event, context = requestActivity(c)) {
  // Hono also supports standalone fetches without a Worker execution context.
  const notification = async () => {
    if (event.type !== 'plan.created' && event.type !== 'user.registered') return
    const outcome = await enqueueNotification(c.env.DB, context.id, context.occurredAt, event)
    if (outcome === 'unified') {
      // The unified outbox is consumed inline so a producer switched to
      // `unified` delivers in the same request; the scheduled handler stays
      // the fallback.
      await processNotificationDeliveries(c.env).catch(() => console.warn('notification_center_dispatch_failed'))
    } else if (outcome === 'legacy') {
      await deliverNotifications(c.env, context.id)
    }
  }
  const task = Promise.all([
    // User mail enqueues inside writeActivity; deliver right after so a web or
    // user action sends immediately. Cron-written events are delivered by the
    // scheduled handler. The unified outbox is consumed inline as well so
    // producers switched to `unified` mode deliver in the same request.
    writeActivity(c.env.DB, context, event)
      .then(() => Promise.all([
        deliverUserMail(c.env.DB),
        processNotificationDeliveries(c.env),
      ]))
      .catch(() => console.warn('user_mail_dispatch_failed')),
    notification().catch(() => console.warn('notification_dispatch_failed'))])
  try {
    c.executionCtx.waitUntil(task)
  } catch {
    void task
  }
}

export async function writeActivity(db: D1Database, context: EventContext, event: Event) {
  try {
    await persistActivity(db, context, event)
  } catch {
    console.warn(JSON.stringify({ event: 'activity_write_failed', count: 1 }))
  }
  // Best effort: enqueue user notification mail for the plan §3 items. The
  // policy prefilter makes this a no-op unless the admin enabled user mail;
  // the producer switch (legacy/shadow/unified) decides the actual pipeline.
  await enqueueUserMail(db, context.id, context.occurredAt, event)
    .catch(() => console.warn(JSON.stringify({ event: 'user_mail_enqueue_failed' })))
}

async function persistActivity(db: D1Database, context: EventContext, event: Event) {
  const subject = event.subjectUserId ?? null
  const actor = event.actorId ?? null
  const subscription = event.type === 'subscription.fetch' ? event : null
  const member = subscription?.details.memberId ?? null
  const insert = db.prepare(`INSERT INTO activity_events (
    rowid, id, occurred_at, type, outcome, schema_version, trace_id, subject_user_id, actor_id,
    actor_type, resource_type, resource_id, request_host, http_status, output_format, client_name,
    country_code, details_json)
    SELECT sequence+1, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    FROM activity_event_watermark
    WHERE coalesce((SELECT value FROM system_settings WHERE key='activity_log_enabled'), 'true')='true'
      AND NOT EXISTS (SELECT 1 FROM json_each(json_array(?, ?, ?)) AS person
        WHERE person.value IS NOT NULL AND NOT EXISTS
          (SELECT 1 FROM users WHERE id=person.value AND deleted_at IS NULL))
    ON CONFLICT(id) DO NOTHING`).bind(context.id, context.occurredAt, event.type,
    subscription?.outcome ?? 'success', context.traceId, subject, actor, event.actorType,
    event.resourceType ?? null, event.resourceId ?? null, context.host ?? null,
    subscription?.httpStatus ?? null, subscription?.outputFormat ?? null,
    subscription?.clientName ?? null, subscription?.countryCode ?? null,
    JSON.stringify(event.details ?? {}), subject, actor, member)
  const statements = [insert]
  if (context.ip) statements.push(db.prepare(`INSERT INTO activity_event_ips(event_id, ip, collected_at)
    SELECT id, ?, ? FROM activity_events WHERE id=? AND changes()=1
      AND (SELECT value FROM system_settings WHERE key='activity_log_collect_ip')='true'
    ON CONFLICT(event_id) DO NOTHING`).bind(context.ip, context.occurredAt, context.id))

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await db.batch(statements)
      return
    } catch (error) {
      if (attempt === 1) throw error
    }
  }
}

export async function redactActivityUser(db: D1Database, userId: string) {
  const available = await db.prepare("SELECT 1 FROM sqlite_schema WHERE name='activity_event_user_redaction'").first()
  if (available) await db.prepare('INSERT INTO activity_event_user_redaction(user_id) VALUES (?)').bind(userId).run()
}

export const activityDay = 86_400_000

export async function cleanActivity(db: D1Database, now: number) {
  for (const [table, id, timestamp, days] of [
    ['activity_event_ips', 'event_id', 'collected_at', 7],
    ['activity_events', 'id', 'occurred_at', 30],
  ] as const) {
    for (let batch = 0; batch < 10; batch++) {
      const result = await db.prepare(`DELETE FROM ${table} WHERE ${id} IN (
        SELECT ${id} FROM ${table} WHERE ${timestamp}<=? ORDER BY ${timestamp}, ${id} LIMIT 1000
      )`).bind(now - days * activityDay).run()
      if (result.meta.changes < 1000) break
    }
  }
}
