-- N08 security fix: unified retention for verification codes, rate-limit
-- counters and session revocations.
--
-- revoked_sessions gains expires_at: a revocation record must live at least
-- as long as the session it revokes could still be valid (SESSION_TTL is
-- 24h), so existing rows are backfilled to revoked_at + 24h and new rows
-- carry the session's own expiry. Cleanup deletes rows past expires_at.
--
-- email_verifications gains an index on expires_at so the batch retention
-- sweep does not scan; rate_limits already indexes expires_at (0001/0024).
--
-- Rollback: drop the new indexes and the expires_at column. Retention rows
-- are not data of record; losing the column only disables the 0070 sweep,
-- which is the pre-N08 behavior.

ALTER TABLE revoked_sessions ADD COLUMN expires_at TEXT;

UPDATE revoked_sessions
SET expires_at = datetime(revoked_at, '+24 hours')
WHERE expires_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_revoked_sessions_expires ON revoked_sessions(expires_at);

CREATE INDEX IF NOT EXISTS email_verifications_expires_at ON email_verifications(expires_at);
