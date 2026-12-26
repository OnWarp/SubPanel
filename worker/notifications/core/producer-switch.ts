import { getChannelProvider, getNotificationEvent } from './registry.js'
import { readChannel, resolvePolicy } from './policy.js'

// Producer switch (P2). Every legacy mail producer consults this module to
// decide how a single occurrence flows:
//   legacy  - the old pipeline stays the only real sender; nothing is recorded.
//   shadow  - the old pipeline still sends; the unified policy decision is
//             computed and logged for comparison, never sent
//             (p0-migration-test.md section 1, no double real sending).
//   unified - the occurrence is handed to emitNotification and the legacy
//             enqueue is skipped entirely.
// Rollback is a single mode flip back to shadow/legacy; both pipelines stay
// deployed until the P4 cleanup.

export type ProducerMode = 'legacy' | 'shadow' | 'unified'
export const producerModes: readonly ProducerMode[] = ['legacy', 'shadow', 'unified']

export async function readProducerMode(db: D1Database, eventKey: string, channelId: string): Promise<ProducerMode> {
  try {
    const row = await db.prepare('SELECT mode FROM notification_producer_modes WHERE event_key=? AND channel_id=?')
      .bind(eventKey, channelId).first<{ mode: ProducerMode }>()
    return row?.mode ?? 'legacy'
  } catch {
    // Missing table (pre-0062 database) keeps the legacy pipeline.
    return 'legacy'
  }
}

export async function setProducerMode(
  db: D1Database,
  eventKey: string,
  channelId: string,
  mode: ProducerMode,
  now = new Date().toISOString(),
): Promise<void> {
  await db.prepare(`INSERT INTO notification_producer_modes (event_key, channel_id, mode, updated_at)
    VALUES (?,?,?,?)
    ON CONFLICT(event_key, channel_id) DO UPDATE SET mode=excluded.mode, updated_at=excluded.updated_at`)
    .bind(eventKey, channelId, mode, now).run()
}

export interface ShadowDecisionInput {
  occurrenceKey: string
  eventKey: string
  recipientId: string
  channelId: string
  legacyDecision: 'send' | 'skip'
  legacyReason: string
  unifiedDecision: 'send' | 'skip'
  unifiedReason: string
  now?: number
}

/** Record one shadow comparison row. Failures never break the legacy send. */
export async function recordShadowDecision(db: D1Database, input: ShadowDecisionInput): Promise<void> {
  try {
    await db.prepare(`INSERT INTO notification_shadow_decisions
      (occurrence_key, event_key, recipient_id, channel_id, legacy_decision, legacy_reason,
       unified_decision, unified_reason, match, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(occurrence_key, recipient_id, channel_id) DO UPDATE SET
        legacy_decision=excluded.legacy_decision, legacy_reason=excluded.legacy_reason,
        unified_decision=excluded.unified_decision, unified_reason=excluded.unified_reason,
        match=excluded.match, created_at=excluded.created_at`)
      .bind(input.occurrenceKey, input.eventKey, input.recipientId, input.channelId,
        input.legacyDecision, input.legacyReason, input.unifiedDecision, input.unifiedReason,
        input.legacyDecision === input.unifiedDecision ? 1 : 0, input.now ?? Date.now()).run()
  } catch {
    // A missing table or constraint problem must not disturb the real send.
  }
}

/**
 * The unified-policy decision for one (event, channel, user): the policy
 * matrix plus a usable channel address, mirroring emitNotification's checks.
 */
export async function computeUnifiedDecision(
  env: Env,
  eventKey: string,
  channelId: string,
  userId: string,
): Promise<{ decision: 'send' | 'skip'; reason: string }> {
  const event = getNotificationEvent(eventKey)
  if (!event) return { decision: 'skip', reason: 'unknown_event' }
  const db = env.DB
  const policy = await resolvePolicy(db, event, channelId, userId)
  if (!policy.deliver) return { decision: 'skip', reason: policy.reason }
  const provider = getChannelProvider(channelId)
  if (!provider) return { decision: 'skip', reason: 'no_provider' }
  let config: unknown = {}
  const channel = await db.prepare('SELECT config FROM notification_channels WHERE id=?')
    .bind(channelId).first<{ config: string }>()
  try { config = JSON.parse(channel?.config || '{}') } catch { config = {} }
  const address = await provider.resolveRecipient(env, userId, config)
  if (!address) return { decision: 'skip', reason: 'no_email' }
  return { decision: 'send', reason: 'allowed' }
}

/**
 * The unified-policy decision for an admin-audience occurrence (the legacy
 * 0045 Telegram chain): `send` when the channel is enabled and at least one
 * active administrator is allowed by the policy matrix and has a bound
 * address. Compared against the legacy target-chain decision at the
 * occurrence level; the recipient space differs (legacy chat targets vs
 * admin bindings), so the row records the pseudo-recipient `admins`.
 */
export async function computeUnifiedAdminsDecision(
  env: Env,
  eventKey: string,
  channelId: string,
): Promise<{ decision: 'send' | 'skip'; reason: string }> {
  const event = getNotificationEvent(eventKey)
  if (!event) return { decision: 'skip', reason: 'unknown_event' }
  const channel = await readChannel(env.DB, channelId)
  if (channelId !== 'inapp' && (!channel || !channel.enabled)) return { decision: 'skip', reason: 'channel_disabled' }
  const provider = getChannelProvider(channelId)
  if (!provider) return { decision: 'skip', reason: 'no_provider' }
  const config: unknown = (() => { try { return JSON.parse(channel?.config || '{}') } catch { return {} } })()
  const { results } = await env.DB.prepare(`SELECT id FROM users
    WHERE role='admin' AND enabled=1 AND deleted_at IS NULL ORDER BY id`).all<{ id: string }>()
  for (const admin of results) {
    const policy = await resolvePolicy(env.DB, event, channelId, admin.id)
    if (!policy.deliver) continue
    const address = await provider.resolveRecipient(env, admin.id, config)
    if (address) return { decision: 'send', reason: 'allowed' }
  }
  return { decision: 'skip', reason: 'no_bound_admin' }
}

export interface ProducerModeRow {
  eventKey: string
  channelId: string
  mode: ProducerMode
  updatedAt: string
  shadowTotal: number
  shadowMatched: number
  shadowMismatches: number
  lastDecisionAt: number | null
}

/** Modes with shadow comparison counts per (event, channel) bucket. */
export async function listProducerModes(db: D1Database): Promise<ProducerModeRow[]> {
  const { results } = await db.prepare(`SELECT m.event_key, m.channel_id, m.mode, m.updated_at,
    (SELECT count(*) FROM notification_shadow_decisions s
      WHERE s.event_key=m.event_key AND s.channel_id=m.channel_id) AS shadow_total,
    (SELECT count(*) FROM notification_shadow_decisions s
      WHERE s.event_key=m.event_key AND s.channel_id=m.channel_id AND s.match=1) AS shadow_matched,
    (SELECT max(s.created_at) FROM notification_shadow_decisions s
      WHERE s.event_key=m.event_key AND s.channel_id=m.channel_id) AS last_decision_at
    FROM notification_producer_modes m ORDER BY m.event_key, m.channel_id`).all<{
    event_key: string; channel_id: string; mode: ProducerMode; updated_at: string
    shadow_total: number; shadow_matched: number; last_decision_at: number | null
  }>()
  return results.map(row => ({
    eventKey: row.event_key, channelId: row.channel_id, mode: row.mode, updatedAt: row.updated_at,
    shadowTotal: row.shadow_total, shadowMatched: row.shadow_matched,
    shadowMismatches: row.shadow_total - row.shadow_matched, lastDecisionAt: row.last_decision_at,
  }))
}

export interface ShadowMismatchRow {
  occurrenceKey: string
  eventKey: string
  recipientId: string
  channelId: string
  legacyDecision: string
  legacyReason: string | null
  unifiedDecision: string
  unifiedReason: string | null
  createdAt: number
}

/** Most recent mismatches for manual review (p0-migration-test.md 1.3). */
export async function listRecentShadowMismatches(db: D1Database, limit = 50): Promise<ShadowMismatchRow[]> {
  const { results } = await db.prepare(`SELECT occurrence_key, event_key, recipient_id, channel_id,
    legacy_decision, legacy_reason, unified_decision, unified_reason, created_at
    FROM notification_shadow_decisions WHERE match=0 ORDER BY created_at DESC, occurrence_key DESC LIMIT ?`)
    .bind(limit).all<{
      occurrence_key: string; event_key: string; recipient_id: string; channel_id: string
      legacy_decision: string; legacy_reason: string | null
      unified_decision: string; unified_reason: string | null; created_at: number
    }>()
  return results.map(row => ({
    occurrenceKey: row.occurrence_key, eventKey: row.event_key, recipientId: row.recipient_id,
    channelId: row.channel_id, legacyDecision: row.legacy_decision, legacyReason: row.legacy_reason,
    unifiedDecision: row.unified_decision, unifiedReason: row.unified_reason, createdAt: row.created_at,
  }))
}
