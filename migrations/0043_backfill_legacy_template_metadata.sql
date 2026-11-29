-- PR6 archived the legacy parent. Copy its rows into a retained Delivery
-- parent so the archive can be dropped without cascading into Delivery.
CREATE TABLE IF NOT EXISTS delivery_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  encrypted_token TEXT NOT NULL CHECK (json_type(encrypted_token) = 'object'),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  default_client TEXT NOT NULL CHECK (default_client IN (
    'mihomo', 'singbox', 'surge', 'loon', 'quantumultx', 'v2rayn', 'nekobox', 'shadowrocket', 'generic'
  )),
  revision INTEGER NOT NULL CHECK (revision > 0),
  starts_at INTEGER,
  expires_at INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  plan_id TEXT,
  traffic_gb REAL NOT NULL DEFAULT 0 CHECK (traffic_gb >= 0),
  speed_limit_mbps INTEGER NOT NULL DEFAULT 0 CHECK (speed_limit_mbps >= 0),
  device_limit INTEGER NOT NULL DEFAULT 0 CHECK (device_limit >= 0),
  plan_source TEXT CHECK (plan_source IN ('admin', 'trial')),
  plan_note TEXT NOT NULL DEFAULT '',
  plan_revoked INTEGER NOT NULL DEFAULT 0 CHECK (plan_revoked IN (0, 1)),
  last_reminded_at INTEGER,
  CHECK (starts_at IS NULL OR expires_at IS NULL OR starts_at <= expires_at)
);
INSERT INTO delivery_subscriptions (id, user_id, name, token_hash, token_prefix, encrypted_token, enabled, default_client, revision, starts_at, expires_at, created_at, updated_at, plan_id,
  traffic_gb,
  speed_limit_mbps,
  device_limit,
  plan_source,
  plan_note,
  plan_revoked,
  last_reminded_at)
SELECT id, user_id, name, token_hash, token_prefix, encrypted_token, enabled, default_client, revision, starts_at, expires_at, created_at, updated_at, plan_id,
  traffic_gb,
  speed_limit_mbps,
  device_limit,
  plan_source,
  plan_note,
  plan_revoked,
  last_reminded_at FROM legacy_subscriptions_archive
WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE key='delivery_metadata_backfilled');
CREATE INDEX IF NOT EXISTS delivery_subscriptions_enabled ON delivery_subscriptions(enabled);
CREATE INDEX IF NOT EXISTS delivery_subscriptions_plan_id ON delivery_subscriptions(plan_id);
CREATE UNIQUE INDEX IF NOT EXISTS delivery_subscriptions_token_hash ON delivery_subscriptions(token_hash);
CREATE INDEX IF NOT EXISTS delivery_subscriptions_user_id ON delivery_subscriptions(user_id);

-- Delivery's group selections are subscription-specific, including for
-- subscriptions with no plan or with different orders for the same plan.
CREATE TABLE IF NOT EXISTS delivery_group_order (
  subscription_id TEXT NOT NULL REFERENCES delivery_subscriptions(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (subscription_id, group_id),
  UNIQUE (subscription_id, position)
);
CREATE INDEX IF NOT EXISTS delivery_group_order_group ON delivery_group_order(group_id);

CREATE TABLE IF NOT EXISTS delivery_template_provenance (
  subscription_id TEXT PRIMARY KEY NOT NULL REFERENCES delivery_subscriptions(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL,
  version_no INTEGER NOT NULL CHECK (version_no > 0),
  template_name TEXT NOT NULL,
  redeemed INTEGER NOT NULL CHECK (redeemed IN (0, 1))
);

-- Seed mutable Delivery data only once. A replay after a snapshot write must
-- not restore deleted assignments or override a reused subscription ID.
INSERT INTO delivery_group_order (subscription_id, group_id, position)
SELECT g.subscription_id, g.group_id, g.position FROM subscription_groups g
JOIN legacy_subscriptions_archive a ON a.id=g.subscription_id
WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE key='delivery_metadata_backfilled')
ON CONFLICT DO NOTHING;

-- Use issue-time provenance first, then the mapped template. Preserve an
-- explicit origin for historical imports that never had a mapping.
INSERT INTO delivery_template_provenance (subscription_id, version_id, version_no, template_name, redeemed)
SELECT s.id, v.id, v.version_no, coalesce(b.template_name, t.name), r.id IS NOT NULL
FROM legacy_subscriptions_archive s
LEFT JOIN unified_subscription_mappings m ON m.legacy_subscription_id=s.id
LEFT JOIN entitlement_template_versions mapped ON mapped.template_id=m.template_id
  AND mapped.version_no=(SELECT max(version_no) FROM entitlement_template_versions WHERE template_id=m.template_id)
LEFT JOIN subscription_template_origins o ON o.subscription_id=s.id
LEFT JOIN redemption_records r ON r.subscription_id=s.id
LEFT JOIN redemption_codes c ON c.id=r.code_id
LEFT JOIN redemption_batches b ON b.id=c.batch_id
JOIN entitlement_template_versions v ON v.id=coalesce(b.template_version_id, mapped.id, o.version_id)
JOIN entitlement_templates t ON t.id=v.template_id
WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE key='delivery_metadata_backfilled')
ON CONFLICT (subscription_id) DO NOTHING;

INSERT INTO system_settings (key, value, updated_at)
VALUES ('delivery_metadata_backfilled', 'true', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT (key) DO NOTHING;

DROP TRIGGER IF EXISTS entitlement_group_in_use;
CREATE TRIGGER entitlement_group_in_use
BEFORE DELETE ON groups
WHEN EXISTS (SELECT 1 FROM delivery_group_order WHERE group_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'ENTITLEMENT_GROUP_IN_USE');
END;

CREATE TABLE subscription_creation_pr6_next (
  subscription_id TEXT UNIQUE REFERENCES delivery_subscriptions(id) ON DELETE SET NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('manual', 'legacy')),
  request_key_hash TEXT UNIQUE,
  request_fingerprint TEXT,
  CHECK ((request_key_hash IS NULL) = (request_fingerprint IS NULL))
);
INSERT INTO subscription_creation_pr6_next (subscription_id, source_type, request_key_hash, request_fingerprint)
SELECT subscription_id, source_type, request_key_hash, request_fingerprint FROM subscription_creation;
DROP TABLE subscription_creation;
ALTER TABLE subscription_creation_pr6_next RENAME TO subscription_creation;

CREATE TABLE subscription_nodes_pr6_next (
  subscription_id TEXT NOT NULL REFERENCES delivery_subscriptions(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES nodes(id) DEFERRABLE INITIALLY DEFERRED,
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (subscription_id, node_id)
);
INSERT INTO subscription_nodes_pr6_next (subscription_id, node_id, position)
SELECT subscription_id, node_id, position FROM subscription_nodes;
DROP TABLE subscription_nodes;
ALTER TABLE subscription_nodes_pr6_next RENAME TO subscription_nodes;
CREATE INDEX idx_subscription_nodes_node ON subscription_nodes(node_id);
CREATE TRIGGER subscription_node_enabled
BEFORE INSERT ON subscription_nodes
WHEN NOT EXISTS (SELECT 1 FROM nodes WHERE id = NEW.node_id AND enabled = 1)
BEGIN
  SELECT RAISE(ABORT, 'SUBSCRIPTION_NODE_UNAVAILABLE');
END;

-- Begin plan and P5 metadata backfill.
-- Preserve every historical version, including versions that were never
-- issued or that have no surviving plan definition. The template ID is
-- historical provenance, and the matching plan can be found by its source ID.
CREATE TABLE IF NOT EXISTS plan_template_history (
  id TEXT PRIMARY KEY NOT NULL,
  template_id TEXT NOT NULL,
  version_no INTEGER NOT NULL CHECK (version_no > 0),
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  config_json TEXT NOT NULL CHECK (json_valid(config_json)),
  UNIQUE (template_id, version_no)
);
INSERT INTO plan_template_history (id, template_id, version_no, schema_version, config_json)
SELECT id, template_id, version_no, schema_version, config_json
FROM entitlement_template_versions WHERE true
ON CONFLICT (id) DO NOTHING;

-- The issue-time name belongs to the batch. Multiple batches can refer to
-- the same version with different names.
CREATE TABLE IF NOT EXISTS plan_batch_history (
  id TEXT PRIMARY KEY NOT NULL,
  template_version_id TEXT NOT NULL REFERENCES plan_template_history(id),
  template_name TEXT NOT NULL
);
INSERT INTO plan_batch_history (id, template_version_id, template_name)
SELECT id, template_version_id, template_name FROM redemption_batches WHERE true
ON CONFLICT (id) DO NOTHING;

UPDATE plan_definitions AS p
SET remark=json_set(p.remark, '$.template_duration', json_extract(v.config_json, '$.duration'))
FROM plan_template_history v
WHERE p.source_type='template' AND p.source_id=v.template_id AND v.schema_version=1
  AND v.id=json_extract(CASE WHEN json_valid(p.remark) THEN p.remark END, '$.template_version_id')
  AND coalesce(json_type(CASE WHEN json_valid(p.remark) THEN p.remark END, '$.template_duration'), 'null')='null'
  AND json_type(v.config_json, '$.duration.value')='integer'
  AND json_extract(v.config_json, '$.duration.value')>0
  AND json_extract(v.config_json, '$.duration.unit') IN ('second', 'day', 'week', 'month', 'year');

-- Keep outstanding migrated codes' original group protections.
DROP TRIGGER IF EXISTS redemption_group_in_use;
CREATE TRIGGER redemption_group_in_use
BEFORE DELETE ON groups
WHEN EXISTS (
  SELECT 1 FROM redeem_codes c
  JOIN plan_batch_history b ON b.id=c.batch_id
  JOIN plan_template_history v ON v.id=b.template_version_id
  JOIN json_each(v.config_json, '$.groupIds') AS selected
  WHERE c.id GLOB 'migration:code:*' AND c.enabled=1
    AND c.valid_until>unixepoch('subsec')*1000 AND c.used_count<c.max_uses
    AND selected.value=OLD.id
)
BEGIN
  SELECT RAISE(ABORT, 'REDEMPTION_GROUP_IN_USE');
END;

-- The old issuer and backfill no longer write these objects.
DROP TRIGGER IF EXISTS entitlement_origin_can_issue;
DROP TRIGGER IF EXISTS private_entitlement_legacy_origin;
DROP TRIGGER IF EXISTS unified_subscription_checkpoint_guard;
DROP VIEW IF EXISTS all_redemption_records;

-- Keep historical IDs as text and preserve the rows, indexes and token
-- reservations when the archive and old catalog are removed.
DROP TRIGGER IF EXISTS p5_membership_token_namespace;
CREATE TABLE unified_subscription_mappings_pr6_next (
  legacy_subscription_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  template_id TEXT NOT NULL UNIQUE,
  source_revision INTEGER NOT NULL,
  source_token_hash TEXT NOT NULL,
  original_node_ids TEXT NOT NULL CHECK (json_type(original_node_ids)='array'),
  status TEXT NOT NULL CHECK (status='backfilled'),
  created_at TEXT NOT NULL
);
INSERT INTO unified_subscription_mappings_pr6_next (legacy_subscription_id, user_id, template_id, source_revision, source_token_hash, original_node_ids, status, created_at)
SELECT legacy_subscription_id, user_id, template_id, source_revision, source_token_hash, original_node_ids, status, created_at FROM unified_subscription_mappings;
DROP TABLE unified_subscription_mappings;
ALTER TABLE unified_subscription_mappings_pr6_next RENAME TO unified_subscription_mappings;
CREATE INDEX unified_subscription_mapping_user ON unified_subscription_mappings(user_id);

CREATE TABLE subscription_template_origins_pr6_next (
  subscription_id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL
);
INSERT INTO subscription_template_origins_pr6_next (subscription_id, version_id)
SELECT subscription_id, version_id FROM subscription_template_origins;
DROP TABLE subscription_template_origins;
ALTER TABLE subscription_template_origins_pr6_next RENAME TO subscription_template_origins;
CREATE INDEX idx_subscription_template_origins_version ON subscription_template_origins(version_id);

CREATE TABLE user_entitlements_retained (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active', 'revoked')),
  source TEXT NOT NULL CHECK(source IN ('admin', 'trial')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK(expires_at > starts_at)
);
INSERT INTO user_entitlements_retained
SELECT id,user_id,plan_id,starts_at,expires_at,status,source,note,created_at,updated_at FROM user_entitlements_legacy;
DROP TABLE user_entitlements_legacy;
ALTER TABLE user_entitlements_retained RENAME TO user_entitlements_legacy;
CREATE UNIQUE INDEX user_entitlements_active ON user_entitlements_legacy(user_id) WHERE status = 'active';
CREATE INDEX user_entitlements_user ON user_entitlements_legacy(user_id, created_at);

-- Begin P5 schema retirement.
-- Aggregate tokens from the old access table were imported by 0033,
-- including revoked tokens. Legacy aliases and mappings retain their own
-- digest reservations.
-- Contracted fixtures also apply this section directly after 0041, where
-- the mapping guards already exist.
DROP TRIGGER IF EXISTS p5_member_guard_unified_subscription_mappings_insert;
CREATE TRIGGER p5_member_guard_unified_subscription_mappings_insert BEFORE INSERT ON unified_subscription_mappings
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.source_token_hash)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

DROP TRIGGER IF EXISTS p5_member_guard_unified_subscription_mappings_update;
CREATE TRIGGER p5_member_guard_unified_subscription_mappings_update BEFORE UPDATE OF source_token_hash ON unified_subscription_mappings
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.source_token_hash)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

DROP TRIGGER IF EXISTS p5_membership_token_namespace;
CREATE TRIGGER p5_membership_token_namespace BEFORE INSERT ON p5_membership_tokens
WHEN EXISTS (SELECT 1 FROM subscription_tokens WHERE token_digest=NEW.token_digest)
  OR EXISTS (SELECT 1 FROM legacy_subscription_routes WHERE legacy_token_digest=NEW.token_digest)
  OR EXISTS (SELECT 1 FROM user_subscription_shares WHERE token_hash=NEW.token_digest)
  OR EXISTS (SELECT 1 FROM shares WHERE token_hash=NEW.token_digest)
  OR EXISTS (SELECT 1 FROM unified_subscription_mappings WHERE source_token_hash=NEW.token_digest)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

-- Replace only the FK column in place. Dropping the whole snapshot table
-- would disturb inbound references from batches, instances, codes and jobs.
-- The same column swap can be replayed with foreign keys still enabled.
DROP TRIGGER IF EXISTS p5_plan_snapshots_no_update;
DROP INDEX IF EXISTS p5_plan_snapshots_template;
ALTER TABLE p5_plan_snapshots RENAME COLUMN template_version_id TO historical_template_version_id;
ALTER TABLE p5_plan_snapshots ADD COLUMN template_version_id TEXT;
UPDATE p5_plan_snapshots SET template_version_id=historical_template_version_id
WHERE historical_template_version_id IS NOT NULL;
ALTER TABLE p5_plan_snapshots DROP COLUMN historical_template_version_id;
CREATE INDEX p5_plan_snapshots_template ON p5_plan_snapshots(template_version_id);
CREATE TRIGGER p5_plan_snapshots_no_update BEFORE UPDATE ON p5_plan_snapshots
BEGIN
  SELECT RAISE(ABORT, 'P5 snapshots are immutable');
END;
