-- P5 0038: traffic grant ledger.
-- Bytes are stored as safe integers (<= 2^53 - 1). A traffic batch must carry a
-- positive byte quantity; other purposes must leave the column NULL.

ALTER TABLE p5_redeem_batches ADD COLUMN traffic_bytes INTEGER
  CHECK (traffic_bytes IS NULL OR (typeof(traffic_bytes)='integer' AND traffic_bytes>0 AND traffic_bytes<=9007199254740991));

CREATE TRIGGER p5_redeem_batches_traffic_insert BEFORE INSERT ON p5_redeem_batches
WHEN (NEW.purpose='traffic') <> (NEW.traffic_bytes IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'traffic batches require a byte quantity');
END;
CREATE TRIGGER p5_redeem_batches_traffic_update BEFORE UPDATE OF purpose, traffic_bytes ON p5_redeem_batches
WHEN (NEW.purpose='traffic') <> (NEW.traffic_bytes IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT, 'traffic batches require a byte quantity');
END;

CREATE TABLE p5_traffic_grants (
  id TEXT PRIMARY KEY NOT NULL,
  redemption_id TEXT NOT NULL UNIQUE REFERENCES redemptions(id) ON DELETE RESTRICT,
  instance_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (typeof(bytes)='integer' AND bytes>0 AND bytes<=9007199254740991),
  granted_at INTEGER NOT NULL CHECK (typeof(granted_at)='integer'),
  revoked_at INTEGER CHECK (revoked_at IS NULL OR (typeof(revoked_at)='integer' AND revoked_at>=granted_at)),
  revoked_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  revoke_reason TEXT,
  closed_at INTEGER CHECK (closed_at IS NULL OR (typeof(closed_at)='integer' AND closed_at>=granted_at)),
  FOREIGN KEY (instance_id, user_id) REFERENCES user_plans(id, user_id) ON DELETE RESTRICT,
  CHECK ((revoked_at IS NULL AND revoked_by IS NULL AND revoke_reason IS NULL)
    OR (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND revoke_reason IS NOT NULL))
);
CREATE INDEX p5_traffic_grants_instance_open ON p5_traffic_grants(instance_id, revoked_at, closed_at);

-- The granted quantity is a fact: only the revocation and settlement columns
-- may change afterwards, and no row may be deleted.
CREATE TRIGGER p5_traffic_grants_terms BEFORE UPDATE OF redemption_id, instance_id, user_id, bytes, granted_at ON p5_traffic_grants
BEGIN
  SELECT RAISE(ABORT, 'traffic grant terms are immutable');
END;
CREATE TRIGGER p5_traffic_grants_no_delete BEFORE DELETE ON p5_traffic_grants
BEGIN
  SELECT RAISE(ABORT, 'traffic grants are append-only');
END;

-- Admin revocations are idempotent by request key. The same key replays the
-- stored result; the same key against another grant is a conflict.
CREATE TABLE p5_traffic_revocations (
  idempotency_key TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL REFERENCES p5_traffic_grants(id) ON DELETE RESTRICT,
  actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer')
);
CREATE INDEX p5_traffic_revocations_grant ON p5_traffic_revocations(grant_id);
