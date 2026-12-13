-- F08 security fix: destroy legacy plaintext sensitive-delivery payloads.
-- Deliveries created before the AES-GCM write path stored the raw JSON array
-- of one-time codes in `payload`. Every unclaimed row whose payload is not an
-- AES-GCM envelope (`{"encrypted": ...}`) is wiped here; claimed rows already
-- carry payload='null'. The read path (worker/plans/admin-runtime.ts) now
-- rejects non-encrypted payloads fail-closed, so this migration removes the
-- only remaining plaintext copies in D1.
-- Runs after 0052 in deployment order, so the table always exists here.
UPDATE mcp_sensitive_deliveries
SET payload = 'null'
WHERE consumed_at IS NULL
  AND payload <> 'null'
  AND json_extract(payload, '$.encrypted') IS NULL;
