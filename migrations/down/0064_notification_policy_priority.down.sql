-- Down migration for 0064_notification_policy_priority.sql.
-- Restores the four-mode `mode` column as the source of truth. Original rows
-- keep their pre-migration mode values (the migration never modified them);
-- rows written after 0064 carry the mirrored mode (optional -> opt_out), so
-- no data is lost. `priority` is dropped along with its column.

CREATE TABLE notification_policies_p2 (
  event_id TEXT NOT NULL,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id),
  mode TEXT NOT NULL CHECK (mode IN ('disabled', 'opt_in', 'opt_out', 'required')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (event_id, channel_id)
);

INSERT INTO notification_policies_p2 (event_id, channel_id, mode, updated_at)
SELECT event_id, channel_id, mode, updated_at
FROM notification_policies;

DROP TABLE notification_policies;
ALTER TABLE notification_policies_p2 RENAME TO notification_policies;
