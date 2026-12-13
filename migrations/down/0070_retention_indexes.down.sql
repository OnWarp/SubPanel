-- Down migration for 0070_retention_indexes.sql.
-- Drops the retention indexes and the revoked_sessions.expires_at column;
-- the pre-N08 behavior (no expiry-based sweep of these tables) is restored.
DROP INDEX IF EXISTS idx_revoked_sessions_expires;
DROP INDEX IF EXISTS email_verifications_expires_at;
ALTER TABLE revoked_sessions DROP COLUMN expires_at;
