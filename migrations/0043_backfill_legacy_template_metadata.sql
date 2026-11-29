-- Delivery's group selections are subscription-specific, including for
-- subscriptions with no plan or with different orders for the same plan.
CREATE TABLE IF NOT EXISTS delivery_group_order (
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (subscription_id, group_id),
  UNIQUE (subscription_id, position)
);
CREATE INDEX IF NOT EXISTS delivery_group_order_group ON delivery_group_order(group_id);

CREATE TABLE IF NOT EXISTS delivery_template_provenance (
  subscription_id TEXT PRIMARY KEY NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL,
  version_no INTEGER NOT NULL CHECK (version_no > 0),
  template_name TEXT NOT NULL,
  redeemed INTEGER NOT NULL CHECK (redeemed IN (0, 1))
);

-- Seed mutable Delivery data only once. A replay after a snapshot write must
-- not restore deleted assignments or override a reused subscription ID.
INSERT INTO delivery_group_order (subscription_id, group_id, position)
SELECT subscription_id, group_id, position FROM subscription_groups
WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE key='delivery_metadata_backfilled')
ON CONFLICT DO NOTHING;

INSERT INTO delivery_template_provenance (subscription_id, version_id, version_no, template_name, redeemed)
SELECT s.id, v.id, v.version_no, coalesce(b.template_name, t.name), r.id IS NOT NULL
FROM subscriptions s
LEFT JOIN subscription_template_origins o ON o.subscription_id=s.id
LEFT JOIN redemption_records r ON r.subscription_id=s.id
LEFT JOIN redemption_codes c ON c.id=r.code_id
LEFT JOIN redemption_batches b ON b.id=c.batch_id
JOIN entitlement_template_versions v ON v.id=coalesce(o.version_id, b.template_version_id)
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

-- Begin P5 schema retirement.
-- Aggregate tokens from the old access table were imported by 0033,
-- including revoked tokens. Legacy aliases and mappings retain their own
-- digest reservations.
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
