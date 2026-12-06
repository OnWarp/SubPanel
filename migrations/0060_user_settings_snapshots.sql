-- Stage 5 (plan §5): verification-period snapshots of the unified user-side
-- settings document. Every successful write through the unified settings page
-- or the embedded navigation/shortcuts editors appends one row holding the full
-- document, so a rollback can restore a chosen version without rewinding the
-- revision counter (post-launch admin changes are never overwritten in place;
-- a rollback is itself a new audited revision). Rows are append-only during the
-- verification period and may be pruned once the consolidation is confirmed.
--
-- Rollback: restore a version by applying its document as a new revision via
-- POST /api/admin/system/user-settings/rollback. Do not delete rows; do not
-- reset user_settings_revision backwards.
--
-- Re-running this file is safe (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS user_settings_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  source TEXT NOT NULL CHECK (source IN ('user-settings', 'user-navigation', 'home-shortcuts')),
  document_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS user_settings_snapshots_revision
  ON user_settings_snapshots(revision, id);
