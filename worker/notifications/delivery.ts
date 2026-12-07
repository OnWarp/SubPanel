import { isNotificationEvent, notificationEvents, renderNotification } from '../../shared/notification-events.js'
import type { ActivityEvent } from '../activity/events.js'
import { getSetting } from '../db/settings-repository.js'
import { emitNotification } from './core/service.js'
import {
  computeUnifiedAdminsDecision, readProducerMode, recordShadowDecision,
} from './core/producer-switch.js'
import { credentialHash, resolveTelegramCredential, telegramChannel } from './telegram.js'

export const notificationSwitch = 'notifications_enabled'

export async function connectionIsVerified(env: Env, row: { secret_ref: string; credential_hash: string | null }) {
  const credential = resolveTelegramCredential(env, row.secret_ref)
  return credential && row.credential_hash && await credentialHash(credential) === row.credential_hash ? credential : null
}

/**
 * The legacy 0045 chain decision for one admin-audience occurrence: the
 * master switch plus at least one enabled, verified target with an immediate
 * rule (the same conditions the enqueue SQL applies).
 */
async function legacyAdminTelegramDecision(db: D1Database, eventKey: string): Promise<{ decision: 'send' | 'skip'; reason: string }> {
  if (await getSetting(db, notificationSwitch) !== 'true') return { decision: 'skip', reason: 'master_off' }
  const eligible = await db.prepare(`SELECT 1
    FROM notification_rules r JOIN notification_targets t ON t.id=r.target_id
    JOIN notification_connections c ON c.id=t.connection_id
    WHERE r.event_key=? AND c.channel='telegram' AND r.enabled=1 AND r.mode='immediate' AND r.outcome IN ('any','success')
      AND t.enabled=1 AND t.verified_at IS NOT NULL AND t.verified_connection_version=c.version
      AND c.verified_at IS NOT NULL LIMIT 1`).bind(eventKey).first()
  return eligible ? { decision: 'send', reason: 'ok' } : { decision: 'skip', reason: 'no_verified_target' }
}

/**
 * Producer switch for the legacy admin Telegram chain (P4). Returns
 * `unified` when the occurrence was handed to emitNotification (the legacy
 * enqueue is skipped entirely — no double sending), `legacy` when the legacy
 * outbox row was enqueued, and `none` when nothing applies.
 */
export async function enqueueNotification(
  db: D1Database,
  id: string,
  occurredAt: number,
  event: ActivityEvent,
): Promise<'none' | 'legacy' | 'unified'> {
  if (event.type !== 'plan.created' && event.type !== 'user.registered') return 'none'
  const env = { DB: db } as unknown as Env
  const mode = await readProducerMode(db, event.type, 'telegram')
  if (mode === 'unified') {
    let payload: Record<string, unknown> | null = null
    if (event.type === 'plan.created') {
      payload = /^[a-f0-9-]{36}$/u.test(event.resourceId ?? '') ? { planId: event.resourceId } : null
    } else if (event.type === 'user.registered') {
      const method = event.details?.registrationMethod
      payload = method === 'invite' || method === 'email' ? { registrationMethod: method } : null
    }
    if (!payload) {
      console.warn(`notification_center_emit_skipped:invalid_payload:${event.type}`)
      return 'none'
    }
    await emitNotification(env, {
      eventKey: event.type,
      idempotencyKey: `nc-activity:${id}`,
      payload,
      recipients: [{ type: 'admins' }],
      occurredAt,
    }).catch(error => console.warn(`notification_center_emit_failed:${error instanceof Error ? error.message : error}`))
    return 'unified'
  }
  if (mode === 'shadow') {
    // Same input, two decisions: the legacy target chain vs the unified
    // policy matrix. Recorded for comparison; the legacy pipeline stays the
    // only real sender (p0-migration-test.md section 1, no double sending).
    const [legacy, unified] = await Promise.all([
      legacyAdminTelegramDecision(db, event.type),
      computeUnifiedAdminsDecision(env, event.type, 'telegram'),
    ])
    await recordShadowDecision(db, {
      occurrenceKey: `legacy-activity:${id}`, eventKey: event.type, recipientId: 'admins', channelId: 'telegram',
      legacyDecision: legacy.decision, legacyReason: legacy.reason,
      unifiedDecision: unified.decision, unifiedReason: unified.reason, now: occurredAt,
    })
  }
  if (await getSetting(db, notificationSwitch) !== 'true') return 'none'
  const snapshot = {
    version: notificationEvents[event.type].payloadVersion,
    outcome: 'success',
    time: new Date(occurredAt).toISOString(),
    ...(event.type === 'plan.created' && /^[a-f0-9-]{36}$/u.test(event.resourceId ?? '') ? { planId: event.resourceId } : {}),
    ...(event.type === 'user.registered' && event.details &&
      (event.details.registrationMethod === 'invite' || event.details.registrationMethod === 'email')
      ? { registrationMethod: event.details.registrationMethod } : {}),
  }
  await db.prepare(`INSERT INTO notification_outbox
    (target_id,event_id,event_key,dedupe_key,connection_version,address_version,snapshot,created_at,expires_at,next_attempt_at)
    SELECT t.id, ?, r.event_key, ? || ':' || t.id, c.version, t.address_version, ?, ?, ?, ?
    FROM notification_rules r JOIN notification_targets t ON t.id=r.target_id
    JOIN notification_connections c ON c.id=t.connection_id
    WHERE r.event_key=? AND c.channel='telegram' AND r.enabled=1 AND r.mode='immediate' AND r.outcome IN ('any','success')
      AND t.enabled=1 AND t.verified_at IS NOT NULL AND t.verified_connection_version=c.version
      AND c.verified_at IS NOT NULL
      AND (SELECT value FROM system_settings WHERE key='notifications_enabled')='true'
    ON CONFLICT(dedupe_key) DO NOTHING`).bind(id, id, JSON.stringify(snapshot), occurredAt,
      occurredAt + 86_400_000, occurredAt, event.type).run()
  return 'legacy'
}

type Job = {
  id: number; event_key: string; snapshot: string; address: string; secret_ref: string
  credential_hash: string | null; template: string | null; time_zone: string; eligible: number | null
}

export async function deliverNotifications(env: Env, eventId?: string, channel = telegramChannel()) {
  const db = env.DB
  if (await getSetting(db, notificationSwitch) !== 'true') return
  const now = Date.now()
  await db.prepare(`UPDATE notification_outbox SET status='failed', lease_until=NULL
    WHERE (status='sending' AND lease_until<=?) OR (status='pending' AND expires_at<=?)`).bind(now, now).run()
  const { results } = await db.prepare(`SELECT id FROM notification_outbox
    WHERE status='pending' AND next_attempt_at<=?
    ORDER BY CASE WHEN event_id=? THEN 0 ELSE 1 END, id LIMIT 40`)
    .bind(now, eventId ?? null).all<{ id: number }>()
  // Bound parallel sends and keep lease expiry longer than the adapter timeout.
  for (let offset = 0; offset < results.length; offset += 5) {
    await Promise.all(results.slice(offset, offset + 5).map(async ({ id }) => {
      const claimed = await db.prepare(`UPDATE notification_outbox
        SET status='sending', lease_until=?, attempts=attempts+1
        WHERE id=? AND status='pending' AND expires_at>?
        AND (SELECT value FROM system_settings WHERE key='notifications_enabled')='true'`)
        .bind(Date.now() + 30_000, id, Date.now()).run()
      if (!claimed.meta.changes) return
      const job = await db.prepare(`SELECT o.id, o.event_key, o.snapshot, t.address, c.secret_ref,
        c.credential_hash, r.template, r.time_zone,
        (c.channel='telegram' AND t.enabled=1 AND r.enabled=1 AND r.mode='immediate' AND r.outcome IN ('any','success')
          AND t.verified_at IS NOT NULL AND c.verified_at IS NOT NULL
          AND t.verified_connection_version=c.version AND o.connection_version=c.version
          AND o.address_version=t.address_version
          AND (SELECT value FROM system_settings WHERE key='notifications_enabled')='true') AS eligible
        FROM notification_outbox o JOIN notification_targets t ON t.id=o.target_id
        JOIN notification_connections c ON c.id=t.connection_id
        LEFT JOIN notification_rules r ON r.target_id=t.id AND r.event_key=o.event_key
        WHERE o.id=? AND o.status='sending'`).bind(id).first<Job>()
      if (!job) return
      const credential = job.eligible && await connectionIsVerified(env, job)
      let status = 'cancelled'
      if (credential && isNotificationEvent(job.event_key)) {
        const values = JSON.parse(job.snapshot) as Record<string, string>
        const message = renderNotification(job.event_key, job.template, values, job.time_zone)
        status = await channel.send(credential, job.address, message) ? 'sent' : 'failed'
      }
      await db.prepare(`UPDATE notification_outbox SET status=?, delivered_at=?, lease_until=NULL
        WHERE id=? AND status='sending'`).bind(status, status === 'sent' ? Date.now() : null, job.id).run()
    }))
  }
}
