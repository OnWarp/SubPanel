import type { NotificationEventDefinition, PolicyPriority } from './registry.js'

// Policy resolver (priority model, Roye 2026-12-07 23:44). The in-app
// channel is a necessary feature: it is always on (Roye 2026-12-27) and
// consults no channel switch, administrator priority or user preference.
// External channels require all of: the channel is globally enabled, the
// administrator priority for the combination allows it, the recipient is
// inside the event audience, the user preference allows it (only `optional`
// consults preferences; no preference row means off), and the channel has a
// usable recipient address. An administrator `disabled` row also makes the
// user API refuse changes and stops queued deliveries.
//
// notification_policies keeps a mirrored legacy `mode` column as the rollback
// backup (0064); the code reads and writes `priority` only.

export type PolicyDecision = {
  deliver: boolean
  priority: PolicyPriority
  reason: string
}

const deny = (priority: PolicyPriority, reason: string): PolicyDecision => ({ deliver: false, priority, reason })
const allow = (priority: PolicyPriority): PolicyDecision => ({ deliver: true, priority, reason: 'allowed' })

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
): Promise<PolicyPriority | null> {
  const row = await db.prepare('SELECT priority FROM notification_policies WHERE event_id=? AND channel_id=?')
    .bind(eventId, channelId).first<{ priority: PolicyPriority }>()
  return row?.priority ?? null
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

/** Default priority when no administrator row exists. Transactional events are
 *  always `required` and never consult user preferences. */
export function defaultPolicyPriority(event: NotificationEventDefinition): PolicyPriority {
  return event.kind === 'transactional' ? 'required' : 'optional'
}

export async function resolvePolicy(
  db: D1Database,
  event: NotificationEventDefinition,
  channelId: string,
  userId: string,
): Promise<PolicyDecision> {
  if (channelId === 'inapp') return allow('required')
  const channel = await readChannel(db, channelId)
  if (!channel || !channel.enabled) return deny('disabled', 'channel_disabled')
  const priority = (await readAdminPolicy(db, event.id, channelId)) ?? defaultPolicyPriority(event)
  if (priority === 'disabled') return deny(priority, 'policy_disabled')
  if (priority === 'required') return allow(priority)
  // optional: the user's own preference decides; default off (no row = off).
  const preference = await readUserPreference(db, userId, event.id, channelId)
  return preference === 'opt_in' ? allow(priority) : deny(priority, 'not_opted_in')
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

/** Mirror of the priority in the deprecated legacy `mode` column (rollback
 *  backup until the P4 cleanup; see docs/notifications/policy-priority.md). */
export function legacyModeMirror(priority: PolicyPriority): 'disabled' | 'opt_out' | 'required' {
  return priority === 'required' ? 'required' : priority === 'disabled' ? 'disabled' : 'opt_out'
}

export async function setAdminPolicy(
  db: D1Database,
  eventId: string,
  channelId: string,
  priority: PolicyPriority,
  now = new Date().toISOString(),
): Promise<void> {
  // In-app is always on; only the required mirror may be seeded.
  if (channelId === 'inapp' && priority !== 'required') {
    throw new Error('INAPP_POLICY_NOT_EDITABLE')
  }
  await db.prepare(`INSERT INTO notification_policies (event_id, channel_id, mode, priority, updated_at)
    VALUES (?,?,?,?,?)
    ON CONFLICT(event_id, channel_id) DO UPDATE SET mode=excluded.mode, priority=excluded.priority, updated_at=excluded.updated_at`)
    .bind(eventId, channelId, legacyModeMirror(priority), priority, now).run()
  if (priority === 'disabled') {
    // Administrator-disabled combinations stop all pending work immediately.
    await db.prepare(`UPDATE notification_deliveries SET status='cancelled', updated_at=?
      WHERE channel_id=? AND status IN ('queued','retry_wait','processing')
        AND notification_id IN (SELECT n.id FROM notifications n
          JOIN notification_events e ON e.id=n.event_id WHERE e.event_key=?)`)
      .bind(Date.now(), channelId, eventId).run()
  }
}

export async function listPolicies(db: D1Database) {
  const { results } = await db.prepare('SELECT event_id, channel_id, mode, priority, updated_at FROM notification_policies ORDER BY event_id, channel_id').all()
  return results
}
