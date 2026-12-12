-- Down migration for 0068_session_revocations.sql.
-- Drops the single-session revocation table; the account-level session_version
-- boundary is untouched, so rolling back only re-enables copied-cookie reuse
-- until token expiry, which is the pre-F13 behavior.
DROP INDEX IF EXISTS idx_revoked_sessions_user;
DROP TABLE IF EXISTS revoked_sessions;
