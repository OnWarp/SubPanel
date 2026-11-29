-- The application validates the share's plan reference. Historical shares
-- can still carry an entitlement template ID in the same column.
CREATE TABLE user_subscription_shares_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  template_id TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  record_json TEXT NOT NULL CHECK (json_valid(record_json))
);
INSERT INTO user_subscription_shares_new (id, user_id, template_id, token_hash, record_json)
SELECT id, user_id, template_id, token_hash, record_json FROM user_subscription_shares;
-- SQLite validates trigger bodies at RENAME, while the old table is absent.
DROP TRIGGER IF EXISTS p5_membership_token_namespace;
DROP TABLE user_subscription_shares;
ALTER TABLE user_subscription_shares_new RENAME TO user_subscription_shares;
CREATE INDEX unified_shares_owner ON user_subscription_shares(user_id,id);

-- PR6 manually archived and removed subscriptions. Migration 0014 only
-- rebuilt it. 0043 copies its archived plan ID as historical text.

-- Migrated template group links are guarded by the catalog's plan checks.
-- Keep the ordered Delivery assignment guard until its importer is retired.
DROP TRIGGER IF EXISTS entitlement_group_in_use;
CREATE TRIGGER entitlement_group_in_use
BEFORE DELETE ON groups
WHEN EXISTS (SELECT 1 FROM subscription_groups WHERE group_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'ENTITLEMENT_GROUP_IN_USE');
END;

-- Restore P5 share and token guards after the table name is available.
CREATE TRIGGER p5_membership_token_namespace BEFORE INSERT ON p5_membership_tokens
WHEN EXISTS (SELECT 1 FROM subscription_tokens WHERE token_digest=NEW.token_digest)
  OR EXISTS (SELECT 1 FROM legacy_subscription_routes WHERE legacy_token_digest=NEW.token_digest)
  OR EXISTS (SELECT 1 FROM user_subscription_access WHERE token_hash=NEW.token_digest)
  OR EXISTS (SELECT 1 FROM user_subscription_shares WHERE token_hash=NEW.token_digest)
  OR EXISTS (SELECT 1 FROM shares WHERE token_hash=NEW.token_digest)
  OR EXISTS (SELECT 1 FROM unified_subscription_mappings WHERE source_token_hash=NEW.token_digest)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

CREATE TRIGGER p5_member_guard_user_subscription_shares_insert BEFORE INSERT ON user_subscription_shares
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.token_hash)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

CREATE TRIGGER p5_member_guard_user_subscription_shares_update BEFORE UPDATE OF token_hash ON user_subscription_shares
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.token_hash)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;
