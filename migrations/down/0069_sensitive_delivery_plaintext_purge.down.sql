-- Down migration for 0069_sensitive_delivery_plaintext_purge.sql.
-- The purge is destructive (legacy plaintext payloads are replaced by
-- 'null') and cannot be reversed; rolling back is a no-op by design.
SELECT 1;
