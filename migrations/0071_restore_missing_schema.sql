-- Restore the post-0070 schema of tables absent from the production inventory.
-- Include final indexes and triggers, including guards on existing tables.

CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  duration_days INTEGER NOT NULL CHECK(duration_days > 0),
  traffic_gb REAL NOT NULL DEFAULT 0 CHECK(traffic_gb >= 0),
  speed_limit_mbps INTEGER NOT NULL DEFAULT 0 CHECK(speed_limit_mbps >= 0),
  device_limit INTEGER NOT NULL DEFAULT 0 CHECK(device_limit >= 0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS plan_groups (
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK(position >= 0),
  PRIMARY KEY(plan_id, group_id),
  UNIQUE(plan_id, position)
);

CREATE TABLE IF NOT EXISTS "subscriptions" (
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
  updated_at TEXT NOT NULL, plan_id TEXT REFERENCES plans(id) ON DELETE RESTRICT, traffic_gb REAL NOT NULL DEFAULT 0 CHECK (traffic_gb >= 0), speed_limit_mbps INTEGER NOT NULL DEFAULT 0 CHECK (speed_limit_mbps >= 0), device_limit INTEGER NOT NULL DEFAULT 0 CHECK (device_limit >= 0), plan_source TEXT CHECK (plan_source IN ('admin', 'trial')), plan_note TEXT NOT NULL DEFAULT '', plan_revoked INTEGER NOT NULL DEFAULT 0 CHECK (plan_revoked IN (0, 1)), last_reminded_at INTEGER,
  CHECK (starts_at IS NULL OR expires_at IS NULL OR starts_at <= expires_at)
);

CREATE TABLE IF NOT EXISTS subscription_groups (
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (subscription_id, group_id)
);

CREATE TABLE IF NOT EXISTS subscription_templates (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, draft TEXT NOT NULL,
 published_id TEXT, archived INTEGER NOT NULL DEFAULT 0,
 source_url TEXT, updated_at TEXT NOT NULL
, revision INTEGER NOT NULL DEFAULT 1, draft_hash TEXT, source_fetched_at TEXT, source_etag TEXT, source_last_modified TEXT, created_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z');

CREATE TABLE IF NOT EXISTS subscription_template_versions (
 id TEXT PRIMARY KEY, template_id TEXT NOT NULL REFERENCES subscription_templates(id),
 yaml TEXT NOT NULL, created_at TEXT NOT NULL
, sequence INTEGER NOT NULL DEFAULT 1, normalized_json TEXT, content_hash TEXT, validator_version TEXT, created_by TEXT);

CREATE TABLE IF NOT EXISTS subscription_template_default (
 id INTEGER PRIMARY KEY CHECK(id = 1), template_id TEXT REFERENCES subscription_templates(id)
, revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z');

CREATE TABLE IF NOT EXISTS subscription_template_bindings (
 subscription_id TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('inherit','specific','base')),
 template_id TEXT REFERENCES subscription_templates(id), revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z',
 CHECK((mode = 'specific' AND template_id IS NOT NULL) OR (mode != 'specific' AND template_id IS NULL))
);

CREATE TABLE IF NOT EXISTS conversion_profiles (
  id TEXT PRIMARY KEY,
  legacy_template_id TEXT UNIQUE REFERENCES subscription_templates(id) ON DELETE CASCADE,
  name TEXT,
  created_at TEXT,
  CHECK ((legacy_template_id IS NULL AND name IS NOT NULL AND created_at IS NOT NULL)
    OR (id = legacy_template_id AND name IS NULL AND created_at IS NULL))
);

CREATE TABLE IF NOT EXISTS conversion_profile_versions (
  profile_id TEXT NOT NULL REFERENCES conversion_profiles(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('mihomo','singbox','surge','loon','quantumultx')),
  legacy_version_id TEXT UNIQUE REFERENCES subscription_template_versions(id) ON DELETE CASCADE,
  target_version TEXT,
  source_json TEXT CHECK (source_json IS NULL OR json_valid(source_json)),
  compiled_json TEXT CHECK (compiled_json IS NULL OR json_valid(compiled_json)),
  diagnostics_json TEXT CHECK (diagnostics_json IS NULL OR json_valid(diagnostics_json)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, platform, id),
  CHECK ((platform = 'mihomo' AND legacy_version_id IS NOT NULL AND id = legacy_version_id
    AND source_json IS NULL AND compiled_json IS NULL)
    OR (platform <> 'mihomo' AND legacy_version_id IS NULL AND target_version IS NOT NULL AND source_json IS NOT NULL)),
  CHECK (platform <> 'singbox' OR compiled_json IS NULL OR (
    json_type(compiled_json, '$.outbounds') IS 'array'
    AND json_type(compiled_json, '$.route') IS 'object'
    AND json_type(compiled_json, '$.dns') IS 'object'
    AND (json_type(compiled_json, '$.route.rule_set') IS NULL
      OR json_type(compiled_json, '$.route.rule_set') IS 'array')
  ))
);

CREATE TABLE IF NOT EXISTS conversion_bindings (
  subscription_id TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('singbox','surge','loon','quantumultx')),
  mode TEXT NOT NULL CHECK (mode IN ('inherit','specific','base')),
  profile_id TEXT REFERENCES conversion_profiles(id),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (subscription_id, platform),
  CHECK ((mode = 'specific') = (profile_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS entitlement_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('enabled', 'disabled', 'archived')),
  allow_redemption INTEGER NOT NULL CHECK (allow_redemption IN (0, 1)),
  revision INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS entitlement_template_versions (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES entitlement_templates(id) ON DELETE RESTRICT,
  version_no INTEGER NOT NULL CHECK (version_no > 0),
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  config_json TEXT NOT NULL CHECK (json_valid(config_json)),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (template_id, version_no)
);

CREATE TABLE IF NOT EXISTS redemption_batches (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  template_version_id TEXT NOT NULL REFERENCES entitlement_template_versions(id),
  template_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 500),
  max_uses INTEGER NOT NULL CHECK (max_uses BETWEEN 1 AND 100),
  redeem_deadline INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  note TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  request_key TEXT NOT NULL, template_id TEXT REFERENCES entitlement_templates(id), duration_json TEXT CHECK (duration_json IS NULL OR json_valid(duration_json)),
  UNIQUE (created_by, request_key)
);

CREATE TABLE IF NOT EXISTS redemption_codes (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES redemption_batches(id),
  digest_key_version TEXT NOT NULL,
  code_digest TEXT NOT NULL,
  tail TEXT NOT NULL,
  max_uses INTEGER NOT NULL CHECK (max_uses BETWEEN 1 AND 100),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count BETWEEN 0 AND max_uses),
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
  UNIQUE (digest_key_version, code_digest)
);

CREATE TABLE IF NOT EXISTS redemption_records (
  id TEXT PRIMARY KEY,
  code_id TEXT NOT NULL REFERENCES redemption_codes(id),
  user_id TEXT NOT NULL,
  subscription_id TEXT UNIQUE REFERENCES subscriptions(id) ON DELETE SET NULL,
  issued_subscription_id TEXT NOT NULL UNIQUE,
  subscription_name TEXT NOT NULL,
  expires_at INTEGER,
  redeemed_at TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  replay_verifier TEXT NOT NULL,
  UNIQUE (user_id, idempotency_key),
  UNIQUE (code_id, user_id)
);

CREATE TABLE IF NOT EXISTS conversion_rule_version_snapshots (
  version_id TEXT PRIMARY KEY REFERENCES subscription_template_versions(id) ON DELETE CASCADE,
  versions_json TEXT NOT NULL CHECK (json_type(versions_json) = 'array')
);

CREATE TABLE IF NOT EXISTS private_entitlement_templates (
  template_id TEXT NOT NULL PRIMARY KEY REFERENCES entitlement_templates(id) ON DELETE RESTRICT,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS user_subscription_access (
  user_id TEXT NOT NULL PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE
    CHECK (length(token_hash)=43 AND token_hash NOT GLOB '*[^A-Za-z0-9_-]*'),
  token_prefix TEXT NOT NULL,
  encrypted_token TEXT CHECK (
    CASE WHEN encrypted_token IS NULL THEN 1
         WHEN json_valid(encrypted_token)=0 THEN 0
         ELSE json_type(encrypted_token)='object'
           AND json_type(encrypted_token,'$.version') IS 'integer'
           AND json_extract(encrypted_token,'$.version') IS 1
           AND json_extract(encrypted_token,'$.algorithm') IS 'AES-GCM'
           AND json_type(encrypted_token,'$.iv') IS 'text'
           AND json_type(encrypted_token,'$.ciphertext') IS 'text' END
  ),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  default_client TEXT NOT NULL DEFAULT 'generic' CHECK (default_client IN (
    'mihomo','singbox','surge','loon','quantumultx','v2rayn','nekobox','shadowrocket','generic'
  )),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (
    typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_template_bindings (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  template_id TEXT NOT NULL REFERENCES entitlement_templates(id) ON DELETE RESTRICT,
  starts_at INTEGER NOT NULL CHECK (
    typeof(starts_at)='integer' AND starts_at BETWEEN -8640000000000000 AND 8640000000000000
  ),
  expires_at INTEGER CHECK (
    expires_at IS NULL OR (typeof(expires_at)='integer'
      AND expires_at BETWEEN -8640000000000000 AND 8640000000000000 AND expires_at>starts_at)
  ),
  status TEXT NOT NULL CHECK (status IN ('active','paused','revoked')),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (
    typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991
  ),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id,template_id)
);

CREATE TABLE IF NOT EXISTS binding_redemption_records (
  id TEXT PRIMARY KEY,
  code_id TEXT NOT NULL REFERENCES redemption_codes(id),
  user_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  subscription_name TEXT NOT NULL,
  previous_expires_at INTEGER,
  expires_at INTEGER,
  redeemed_at TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  replay_verifier TEXT NOT NULL,
  FOREIGN KEY (user_id, template_id) REFERENCES user_template_bindings(user_id, template_id),
  UNIQUE (code_id, user_id),
  UNIQUE (user_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS entitlement_plan_policies (
  template_id TEXT PRIMARY KEY REFERENCES entitlement_templates(id),
  plan_id TEXT UNIQUE NOT NULL REFERENCES plans(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS plan_groups_group_id ON plan_groups(group_id);

CREATE UNIQUE INDEX IF NOT EXISTS subscription_groups_position ON subscription_groups(subscription_id, position);

CREATE INDEX IF NOT EXISTS subscription_groups_group_id ON subscription_groups(group_id);

CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_token_hash ON subscriptions(token_hash);

CREATE INDEX IF NOT EXISTS subscriptions_user_id ON subscriptions(user_id);

CREATE INDEX IF NOT EXISTS subscriptions_enabled ON subscriptions(enabled);

CREATE UNIQUE INDEX IF NOT EXISTS idx_subscription_template_versions_template_id_sequence ON subscription_template_versions(template_id, sequence);

CREATE INDEX IF NOT EXISTS idx_subscription_templates_archived_updated ON subscription_templates(archived, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_subscription_template_bindings_template_id ON subscription_template_bindings(template_id);

CREATE INDEX IF NOT EXISTS subscriptions_plan_id ON subscriptions(plan_id);

CREATE INDEX IF NOT EXISTS redemption_batches_created ON redemption_batches(created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS redemption_batches_version ON redemption_batches(template_version_id);

CREATE INDEX IF NOT EXISTS redemption_codes_batch ON redemption_codes(batch_id, id);

CREATE INDEX IF NOT EXISTS redemption_records_created ON redemption_records(redeemed_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS redemption_records_user ON redemption_records(user_id, redeemed_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS subscription_groups_compile_group ON subscription_groups(group_id, subscription_id);

CREATE INDEX IF NOT EXISTS binding_template_users ON user_template_bindings(template_id,user_id);

CREATE INDEX IF NOT EXISTS binding_user_status ON user_template_bindings(user_id,status,expires_at);

CREATE INDEX IF NOT EXISTS binding_active_windows ON user_template_bindings(user_id,starts_at,expires_at) WHERE status='active';

CREATE TRIGGER IF NOT EXISTS conversion_link_template AFTER INSERT ON subscription_templates BEGIN
  INSERT INTO conversion_profiles(id, legacy_template_id) VALUES (NEW.id, NEW.id);
END;

CREATE TRIGGER IF NOT EXISTS conversion_link_version AFTER INSERT ON subscription_template_versions BEGIN
  INSERT INTO conversion_profile_versions(profile_id, id, platform, legacy_version_id, created_at)
    VALUES (NEW.template_id, NEW.id, 'mihomo', NEW.id, NEW.created_at);
END;

CREATE TRIGGER IF NOT EXISTS entitlement_version_no_update
BEFORE UPDATE ON entitlement_template_versions
BEGIN
  SELECT RAISE(ABORT, 'ENTITLEMENT_VERSION_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS entitlement_version_no_delete
BEFORE DELETE ON entitlement_template_versions
BEGIN
  SELECT RAISE(ABORT, 'ENTITLEMENT_VERSION_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS entitlement_version_groups_exist
BEFORE INSERT ON entitlement_template_versions
WHEN EXISTS (
  SELECT 1 FROM json_each(NEW.config_json, '$.groupIds') AS selected
  WHERE NOT EXISTS (SELECT 1 FROM groups WHERE id = selected.value)
)
BEGIN
  SELECT RAISE(ABORT, 'ENTITLEMENT_GROUP_MISSING');
END;

CREATE TRIGGER IF NOT EXISTS entitlement_version_nodes_exist
BEFORE INSERT ON entitlement_template_versions
WHEN EXISTS (
  SELECT 1 FROM json_each(NEW.config_json, '$.nodeIds') AS selected
  WHERE NOT EXISTS (SELECT 1 FROM nodes WHERE id = selected.value AND enabled = 1)
)
BEGIN
  SELECT RAISE(ABORT, 'ENTITLEMENT_NODE_MISSING');
END;

CREATE TRIGGER IF NOT EXISTS subscription_batch_item_audit AFTER UPDATE OF outcome ON compile_job_items
WHEN OLD.outcome IS NULL AND NEW.outcome IS NOT NULL BEGIN
  INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, detail, created_at)
  SELECT lower(hex(randomblob(16))), actor_user_id,
    'subscription_batch.' || json_extract(operation_json,'$.input.action'), 'subscriptions', NEW.subscription_id,
    json_object('jobId', id, 'outcome', NEW.outcome, 'errorCode', NEW.error_code,
      'copyId', NEW.copy_id, 'planId', json_extract(operation_json,'$.input.planId'),
      'binding', json_extract(operation_json,'$.input.templateBinding')),
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM compile_jobs WHERE id=NEW.job_id;
END;

CREATE TRIGGER IF NOT EXISTS private_entitlement_scope_update BEFORE UPDATE ON private_entitlement_templates
BEGIN
  SELECT RAISE(ABORT, 'ENTITLEMENT_SCOPE_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS private_entitlement_scope_delete BEFORE DELETE ON private_entitlement_templates
BEGIN
  SELECT RAISE(ABORT, 'ENTITLEMENT_SCOPE_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS binding_private_owner_insert
BEFORE INSERT ON user_template_bindings
WHEN EXISTS (
  SELECT 1 FROM private_entitlement_templates t WHERE t.template_id=NEW.template_id
    AND t.owner_user_id IS NOT NEW.user_id
)
BEGIN
  SELECT RAISE(ABORT, 'ENTITLEMENT_OWNER_MISMATCH');
END;

CREATE TRIGGER IF NOT EXISTS binding_identity_immutable
BEFORE UPDATE OF user_id, template_id ON user_template_bindings
WHEN NEW.user_id IS NOT OLD.user_id OR NEW.template_id IS NOT OLD.template_id
BEGIN
  SELECT RAISE(ABORT, 'BINDING_IDENTITY_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS redemption_batch_shared_insert
BEFORE INSERT ON redemption_batches
WHEN EXISTS (
  SELECT 1 FROM entitlement_template_versions v JOIN private_entitlement_templates t ON t.template_id=v.template_id
  WHERE v.id=NEW.template_version_id
)
BEGIN
  SELECT RAISE(ABORT, 'REDEMPTION_PRIVATE_TEMPLATE');
END;

CREATE TRIGGER IF NOT EXISTS redemption_batch_shared_update
BEFORE UPDATE OF template_version_id ON redemption_batches
WHEN EXISTS (
  SELECT 1 FROM entitlement_template_versions v JOIN private_entitlement_templates t ON t.template_id=v.template_id
  WHERE v.id=NEW.template_version_id
)
BEGIN
  SELECT RAISE(ABORT, 'REDEMPTION_PRIVATE_TEMPLATE');
END;

CREATE TRIGGER IF NOT EXISTS private_entitlement_scope_insert BEFORE INSERT ON private_entitlement_templates
WHEN EXISTS (SELECT 1 FROM entitlement_templates WHERE id=NEW.template_id AND allow_redemption=1)
  OR EXISTS (SELECT 1 FROM entitlement_template_versions WHERE template_id=NEW.template_id)
BEGIN
  SELECT RAISE(ABORT, 'ENTITLEMENT_SCOPE_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS private_entitlement_redemption_policy BEFORE UPDATE OF allow_redemption ON entitlement_templates
WHEN NEW.allow_redemption=1 AND EXISTS (SELECT 1 FROM private_entitlement_templates WHERE template_id=NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'REDEMPTION_PRIVATE_TEMPLATE');
END;

CREATE TRIGGER IF NOT EXISTS unified_entitlement_archive BEFORE UPDATE OF status ON entitlement_templates
WHEN NEW.status='archived' AND OLD.status<>'archived' AND (
  EXISTS (SELECT 1 FROM user_template_bindings b WHERE b.template_id=NEW.id AND b.status<>'revoked'
    AND (b.expires_at IS NULL OR b.expires_at>unixepoch('subsec')*1000))

)
BEGIN
  SELECT RAISE(ABORT, 'ENTITLEMENT_IN_USE');
END;

CREATE TRIGGER IF NOT EXISTS p5_member_guard_user_subscription_access_insert BEFORE INSERT ON user_subscription_access
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.token_hash)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

CREATE TRIGGER IF NOT EXISTS p5_member_guard_user_subscription_access_update BEFORE UPDATE OF token_hash ON user_subscription_access
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.token_hash)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

INSERT OR IGNORE INTO subscription_template_default(id,template_id) VALUES(1,NULL);
