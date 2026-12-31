import './events.js'
import './providers.js'
import { getChannelProvider, getNotificationEvent, type DeliveryStatus, type SendResult } from './registry.js'
import { sendTimeAllowed } from './policy.js'
import { getTemplateVersion } from './templates.js'

// Delivery consumer (P1). The only queue facility in this Worker is the
// catalog-refresh queue, which is unrelated, so the outbox is D1-backed and
// consumed by the scheduled handler (see worker/index.ts) plus inline after
// emit in tests. Claims are atomic (conditional UPDATE), leases survive
// crashes, temporary errors back off exponentially with jitter, provider
// Retry-After hints win, permanent errors never retry, and each channel of a
// notification is delivered independently.

export interface ProcessOptions {
  limit?: number
  leaseMs?: number
  now?: number
  baseBackoffMs?: number
  maxBackoffMs?: number
}

export interface ProcessSummary {
  claimed: number
  sent: number
  retry: number
  failed: number
  skipped: number
}

const DEFAULT_LEASE_MS = 30_000
const DEFAULT_BASE_BACKOFF_MS = 60_000
const DEFAULT_MAX_BACKOFF_MS = 30 * 60_000

export function backoffDelay(attempt: number, baseMs: number, maxMs: number, rand: () => number = Math.random): number {
  const exponential = Math.min(baseMs * 2 ** Math.max(0, attempt - 1), maxMs)
  // Full jitter: [50%, 100%] of the exponential delay.
  return Math.round(exponential * (0.5 + rand() * 0.5))
}

type DeliveryRow = {
  id: string
  notification_id: string
  channel_id: string
  status: DeliveryStatus
  attempts: number
  max_attempts: number
  next_attempt_at: number
  template_id: string
  template_version: number
  locale: string
  recipient_id: string
  event_key: string
  payload: string
}

export async function processNotificationDeliveries(env: Env, options: ProcessOptions = {}): Promise<ProcessSummary> {
  const db = env.DB
  const now = options.now ?? Date.now()
  const limit = options.limit ?? 40
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS
  const baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS
  const maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS
  const summary: ProcessSummary = { claimed: 0, sent: 0, retry: 0, failed: 0, skipped: 0 }

  // Crash recovery: leases that expired while a consumer was processing fall
  // back to retry_wait, or to failed when the attempt budget is exhausted.
  await db.prepare(`UPDATE notification_deliveries SET status=CASE WHEN attempts>=max_attempts THEN 'failed' ELSE 'retry_wait' END,
    lease_until=NULL, error='lease expired', updated_at=? WHERE status='processing' AND channel_id<>'inapp' AND lease_until IS NOT NULL AND lease_until<=?`)
    .bind(now, now).run()

  const { results } = await db.prepare(`SELECT id FROM notification_deliveries
    WHERE status IN ('queued','retry_wait') AND channel_id<>'inapp' AND next_attempt_at<=?
    ORDER BY next_attempt_at, id LIMIT ?`).bind(now, limit).all<{ id: string }>()

  for (const { id } of results) {
    // Atomic claim: only one consumer wins the row.
    const claim = await db.prepare(`UPDATE notification_deliveries
      SET status='processing', lease_until=?, attempts=attempts+1, updated_at=?
      WHERE id=? AND status IN ('queued','retry_wait') AND next_attempt_at<=?`)
      .bind(now + leaseMs, now, id, now).run()
    if (!claim.meta.changes) continue
    summary.claimed += 1
    const row = await db.prepare(`SELECT d.id, d.notification_id, d.channel_id, d.status, d.attempts, d.max_attempts,
      d.next_attempt_at, d.template_id, d.template_version, d.locale, n.recipient_id, e.event_key, e.payload
      FROM notification_deliveries d JOIN notifications n ON n.id=d.notification_id
      JOIN notification_events e ON e.id=n.event_id
      WHERE d.id=? AND d.status='processing'`).bind(id).first<DeliveryRow>()
    if (!row) continue
    const outcome = await deliverOne(env, row, { now, baseBackoffMs, maxBackoffMs })
    summary[outcome] += 1
  }
  return summary
}

type DeliverOutcome = 'sent' | 'retry' | 'failed' | 'skipped'

async function deliverOne(
  env: Env,
  row: DeliveryRow,
  options: { now: number; baseBackoffMs: number; maxBackoffMs: number },
): Promise<DeliverOutcome> {
  const db = env.DB
  const event = getNotificationEvent(row.event_key)
  const finish = async (status: DeliveryStatus, error: string | null, nextAttemptAt: number, outcome: DeliverOutcome) => {
    // Only write if we still hold the lease; a recovered row is owned by
    // another consumer by then.
    await db.prepare(`UPDATE notification_deliveries SET status=?, error=?, next_attempt_at=?, lease_until=NULL, updated_at=?
      WHERE id=? AND status='processing' AND lease_until>?`)
      .bind(status, error, nextAttemptAt, options.now, row.id, options.now).run()
    await db.prepare(`INSERT INTO notification_delivery_attempts (delivery_id, attempt, outcome, error, attempted_at)
      VALUES (?,?,?,?,?)`).bind(row.id, row.attempts, outcome, error, options.now).run()
    return outcome
  }

  if (!event) return finish('failed', 'unknown event', row.next_attempt_at, 'failed')

  // Send-time re-check: current policy, channel state and binding.
  const decision = await sendTimeAllowed(db, event, row.channel_id, row.recipient_id)
  if (!decision.deliver) return finish('skipped', decision.reason, row.next_attempt_at, 'skipped')
  const provider = getChannelProvider(row.channel_id)
  const channel = await db.prepare('SELECT config, enabled FROM notification_channels WHERE id=?')
    .bind(row.channel_id).first<{ config: string; enabled: number }>()
  if (!provider || (!channel || !channel.enabled)) return finish('skipped', 'channel_disabled', row.next_attempt_at, 'skipped')
  const config: unknown = (() => { try { return JSON.parse(channel?.config || '{}') } catch { return {} } })()
  const problems = await provider.validateConfig(env, config)
  if (problems.length) return finish('skipped', `channel_unconfigured: ${problems[0]}`, row.next_attempt_at, 'skipped')
  const address = await provider.resolveRecipient(env, row.recipient_id, config)
  if (!address) return finish('skipped', 'no_valid_address', row.next_attempt_at, 'skipped')

  const template = await getTemplateVersion(db, row.template_id, row.template_version)
  if (!template) return finish('failed', 'template version missing', row.next_attempt_at, 'failed')

  const payload = JSON.parse(row.payload) as Record<string, unknown>
  const result = await provider.send(env, config, {
    deliveryId: row.id,
    recipient: { userId: row.recipient_id, address },
    template,
    payload,
    locale: row.locale,
  }).catch((error): SendResult => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))

  if (result.ok) return finish('sent', null, row.next_attempt_at, 'sent')
  if (result.permanent) return finish('failed', result.error ?? 'permanent failure', row.next_attempt_at, 'failed')
  if (row.attempts >= row.max_attempts) return finish('failed', result.error ?? 'max attempts reached', row.next_attempt_at, 'failed')
  const delay = result.retryAfterMs ?? backoffDelay(row.attempts, options.baseBackoffMs, options.maxBackoffMs)
  return finish('retry_wait', result.error ?? null, options.now + delay, 'retry')
}

/** Admin-triggered retry of a failed delivery: back to queued immediately. */
export async function retryDelivery(db: D1Database, id: string, now = Date.now()): Promise<boolean> {
  const result = await db.prepare(`UPDATE notification_deliveries SET status='queued', error=NULL, next_attempt_at=?, updated_at=?
    WHERE id=? AND channel_id<>'inapp' AND status IN ('failed','retry_wait','cancelled')`)
    .bind(now, now, id).run()
  return Boolean(result.meta.changes)
}
