-- Rollback for 0064_notification_center_p4.sql: remove the two seeded
-- producer-mode rows (only if still at their seeded `shadow` value, so a
-- rollback never discards an operator's deliberate switch) and recreate the
-- dead table exactly as 0045 defined it.

DELETE FROM notification_producer_modes
  WHERE event_key IN ('plan.created', 'user.registered') AND channel_id = 'telegram' AND mode = 'shadow';

CREATE TABLE IF NOT EXISTS notification_digest_batches (
  id INTEGER PRIMARY KEY,
  target_id TEXT NOT NULL REFERENCES notification_targets(id),
  event_key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  window_end INTEGER NOT NULL,
  event_count INTEGER NOT NULL DEFAULT 0,
  sealed_at INTEGER,
  outbox_id INTEGER REFERENCES notification_outbox(id),
  UNIQUE (target_id, event_key, window_start)
);
