-- Notification policy priority model (Roye 2026-12-07 23:44): the four-mode
-- matrix (disabled/opt_in/opt_out/required) is replaced by three priorities
-- (required/optional/disabled). The administrator only sets a priority; an
-- `optional` combination delivers only when the user enabled it in their own
-- preferences (default off).
--
-- Mapping: disabled -> disabled, required -> required, opt_in -> optional,
-- opt_out -> optional. User preference rows are NOT modified: the values
-- keep their meaning (opt_in = user enabled, opt_out = user disabled) and the
-- semantic change is the default for a missing row (previously subscribed
-- under opt_out, now off). Implicitly-on users therefore become default-off
-- without any row being written; explicitly saved rows keep their values.
--
-- The `mode` column is retained as a deprecated rollback backup and mirrors
-- `priority` on every new write (optional -> opt_out) until the P4 cleanup,
-- following the same discipline as 0062 (legacy tables stay untouched as the
-- rollback backup). The table rebuild below is re-runnable: re-applying the
-- file reproduces the same rows (mode only ever holds four-mode values).

CREATE TABLE notification_policies_v3 (
  event_id TEXT NOT NULL,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id),
  mode TEXT NOT NULL CHECK (mode IN ('disabled', 'opt_in', 'opt_out', 'required')),
  priority TEXT NOT NULL CHECK (priority IN ('required', 'optional', 'disabled')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (event_id, channel_id)
);

INSERT INTO notification_policies_v3 (event_id, channel_id, mode, priority, updated_at)
SELECT event_id, channel_id, mode,
  CASE mode
    WHEN 'required' THEN 'required'
    WHEN 'disabled' THEN 'disabled'
    ELSE 'optional'
  END,
  updated_at
FROM notification_policies;

DROP TABLE notification_policies;
ALTER TABLE notification_policies_v3 RENAME TO notification_policies;
