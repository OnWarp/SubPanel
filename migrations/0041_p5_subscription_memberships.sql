ALTER TABLE p5_plan_snapshots ADD COLUMN sharing_allowed INTEGER NOT NULL DEFAULT 0 CHECK (sharing_allowed IN (0,1));

CREATE TABLE p5_subscription_memberships (
  id TEXT PRIMARY KEY NOT NULL,
  instance_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  member_user_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN ('invited','active','removed','declined','expired')),
  invited_at INTEGER NOT NULL,
  invite_expires_at INTEGER NOT NULL CHECK (invite_expires_at>invited_at),
  accepted_at INTEGER,
  ended_at INTEGER,
  version INTEGER NOT NULL CHECK (typeof(version)='integer' AND version>0),
  FOREIGN KEY (instance_id,owner_user_id) REFERENCES user_plans(id,user_id),
  CHECK (member_user_id<>owner_user_id),
  CHECK ((status IN ('removed','declined','expired'))=(ended_at IS NOT NULL)),
  CHECK (status<>'active' OR accepted_at IS NOT NULL)
);
CREATE UNIQUE INDEX p5_memberships_live ON p5_subscription_memberships(instance_id,member_user_id)
  WHERE status IN ('invited','active');
CREATE INDEX p5_memberships_member ON p5_subscription_memberships(member_user_id,status);
CREATE INDEX p5_memberships_instance ON p5_subscription_memberships(instance_id,status);
CREATE INDEX p5_memberships_expiry ON p5_subscription_memberships(invite_expires_at) WHERE status='invited';

CREATE TABLE p5_membership_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  membership_id TEXT NOT NULL REFERENCES p5_subscription_memberships(id),
  token_digest TEXT NOT NULL UNIQUE CHECK (length(token_digest)=43 AND token_digest NOT GLOB '*[^A-Za-z0-9_-]*'),
  token_ciphertext TEXT,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE UNIQUE INDEX p5_membership_tokens_active ON p5_membership_tokens(membership_id) WHERE revoked_at IS NULL;

CREATE TABLE p5_membership_requests (
  actor_id TEXT NOT NULL REFERENCES users(id),
  request_key TEXT NOT NULL,
  membership_id TEXT NOT NULL REFERENCES p5_subscription_memberships(id),
  action TEXT NOT NULL CHECK (action IN ('invite','accept','decline','leave','remove','admin_remove')),
  fingerprint TEXT NOT NULL,
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (actor_id,request_key)
);

CREATE TRIGGER p5_membership_ends_token AFTER UPDATE OF status ON p5_subscription_memberships
WHEN OLD.status='active' AND NEW.status IN ('removed','declined','expired')
BEGIN
  UPDATE p5_membership_tokens SET revoked_at=NEW.ended_at WHERE membership_id=NEW.id AND revoked_at IS NULL;
END;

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

CREATE TRIGGER p5_member_guard_subscription_tokens_insert BEFORE INSERT ON subscription_tokens
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.token_digest)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

CREATE TRIGGER p5_member_guard_subscription_tokens_update BEFORE UPDATE OF token_digest ON subscription_tokens
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.token_digest)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

CREATE TRIGGER p5_member_guard_legacy_subscription_routes_insert BEFORE INSERT ON legacy_subscription_routes
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.legacy_token_digest)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

CREATE TRIGGER p5_member_guard_legacy_subscription_routes_update BEFORE UPDATE OF legacy_token_digest ON legacy_subscription_routes
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.legacy_token_digest)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

CREATE TRIGGER p5_member_guard_user_subscription_access_insert BEFORE INSERT ON user_subscription_access
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.token_hash)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

CREATE TRIGGER p5_member_guard_user_subscription_access_update BEFORE UPDATE OF token_hash ON user_subscription_access
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.token_hash)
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

CREATE TRIGGER p5_member_guard_shares_insert BEFORE INSERT ON shares
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.token_hash)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

CREATE TRIGGER p5_member_guard_shares_update BEFORE UPDATE OF token_hash ON shares
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.token_hash)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

CREATE TRIGGER p5_member_guard_unified_subscription_mappings_insert BEFORE INSERT ON unified_subscription_mappings
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.source_token_hash)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

CREATE TRIGGER p5_member_guard_unified_subscription_mappings_update BEFORE UPDATE OF source_token_hash ON unified_subscription_mappings
WHEN EXISTS (SELECT 1 FROM p5_membership_tokens WHERE token_digest=NEW.source_token_hash)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

CREATE TRIGGER p5_member_digest_immutable BEFORE UPDATE OF token_digest ON p5_membership_tokens
WHEN NEW.token_digest<>OLD.token_digest
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;
