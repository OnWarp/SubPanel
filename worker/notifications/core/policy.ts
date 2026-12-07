import type { NotificationEventDefinition, PolicyMode } from './registry.js'

// Policy resolver (P1). Effective delivery for one (event, channel, user)
// requires all of: the channel is globally enabled, the administrator policy
// for the combination allows it, the recipient is inside the event audience,
// the user preference allows it (unless the mode is `required`), and the
// channel has a usable recipient address. An administrator `disabled` row
// also makes the user API refuse changes and stops queued deliveries.

export type PolicyDecision = {
  deliver: boolean
  mode: PolicyMode
  reason: string
}

const deny = (mode: PolicyMode, reason: string): PolicyDecision => ({ deliver: false, mode, reason })
const allow = (mode: PolicyMode): PolicyDecision => ({ deliver: true, mode, reason: 'allowed' })

export async function readChannel(
  db: D1Database,
  channelId: string,
): Promise<{ id: string; enabled: number; config: string } | null> {
  return db.prepare('SELECT id, enabled, config FROM notification_channels WHERE id=?')
    .bind(channelId).first<{ id: string; enabled: number; config: string }>()
}

export async function readAdminPolicy(
  db: D1Database,
  eventId: string,
  channelId: string,
): Promise<PolicyMode | null> {
  const row = await db.prepare('SELECT mode FROM notification_policies WHERE event_id=? AND channel_id=?')
    .bind(eventId, channelId).first<{ mode: PolicyMode }>()
  return row?.mode ?? null
}

export async function readUserPreference(
  db: D1Database,
  userId: string,
  eventId: string,
  channelId: string,
): Promise<'opt_in' | 'opt_out' | null> {
  const row = await db.prepare('SELECT mode FROM notification_preferences WHERE user_id=? AND event_id=? AND channel_id=?')
    .bind(userId, eventId, channelId).first<{ mode: 'opt_in' | 'opt_out' }>()
  return row?.mode ?? null
}

/** Default mode when no administrator row exists. Transactional events are
 *  always `required` and never consult user preferences. */
export function defaultPolicyMode(event: NotificationEventDefinition): PolicyMode {
  return event.kind === 'transactional' ? 'required' : 'opt_out'
}

export async function resolvePolicy(
  db: D1Database,
  event: NotificationEventDefinition,
  channelId: string,
  userId: string,
): Promise<PolicyDecision> {
  const channel = await readChannel(db, channelId)
  if (!channel || !channel.enabled) return deny('disabled', 'channel_disabled')
  const mode = (await readAdminPolicy(db, event.id, channelId)) ?? defaultPolicyMode(event)
  if (mode === 'disabled') return deny(mode, 'policy_disabled')
  if (mode === 'required') return allow(mode)
  const preference = await readUserPreference(db, userId, event.id, channelId)
  if (mode === 'opt_in') return preference === 'opt_in' ? allow(mode) : deny(mode, 'not_opted_in')
  // opt_out: deliver unless the user opted out (no row means subscribed).
  return preference === 'opt_out' ? deny(mode, 'user_opt_out') : allow(mode)
}

/** Re-check at send time; mirrors resolvePolicy but never throws on a missing
 *  channel row. Used by the delivery consumer right before provider.send. */
export async function sendTimeAllowed(
  db: D1Database,
  event: NotificationEventDefinition,
  channelId: string,
  userId: string,
): Promise<PolicyDecision> {
  return resolvePolicy(db, event, channelId, userId)
}

export async function setAdminPolicy(
  db: D1Database,
  eventId: string,
  channelId: string,
  mode: PolicyMode,
  now = new Date().toISOString(),
): Promise<void> {
  await db.prepare(`INSERT INTO notification_policies (event_id, channel_id, mode, updated_at)
    VALUES (?,?,?,?)
    ON CONFLICT(event_id, channel_id) DO UPDATE SET mode=excluded.mode, updated_at=excluded.updated_at`)
    .bind(eventId, channelId, mode, now).run()
  if (mode === 'disabled') {
    // Administrator-disabled combinations stop all pending work immediately.
    await db.prepare(`UPDATE notification_deliveries SET status='cancelled', updated_at=?
      WHERE channel_id=? AND status IN ('queued','retry_wait','processing')
        AND notification_id IN (SELECT n.id FROM notifications n
          JOIN notification_events e ON e.id=n.event_id WHERE e.event_key=?)`)
      .bind(Date.now(), channelId, eventId).run()
  }
}

export async function listPolicies(db: D1Database) {
  const { results } = await db.prepare('SELECT event_id, channel_id, mode, updated_at FROM notification_policies ORDER BY event_id, channel_id').all()
  return results
}
