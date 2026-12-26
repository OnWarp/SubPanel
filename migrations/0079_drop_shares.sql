-- Remove the share feature entirely (Roye, 2026-12-27): share pages,
-- share API routes, admin/MCP share actions and share settings are gone
-- from the code. This migration drops the share data model only;
-- subscriptions, plan definitions, plan members and subscription tokens
-- are untouched.
--
-- Production row counts verified before applying (2026-12-27):
-- shares = 0, user_subscription_shares = 0. A full D1 backup was taken
-- before this migration ran.
--
-- Idempotency: DROP statements use IF EXISTS and the deletes are
-- no-ops when the rows are already gone, so re-running is safe. The
-- p5 membership token namespace trigger is recreated without the two
-- share-table checks; its other namespace checks are unchanged.

DROP TRIGGER IF EXISTS p5_member_guard_shares_insert;
DROP TRIGGER IF EXISTS p5_member_guard_shares_update;
DROP TRIGGER IF EXISTS p5_member_guard_user_subscription_shares_insert;
DROP TRIGGER IF EXISTS p5_member_guard_user_subscription_shares_update;

DROP TRIGGER IF EXISTS p5_membership_token_namespace;
CREATE TRIGGER p5_membership_token_namespace BEFORE INSERT ON p5_membership_tokens
WHEN EXISTS (SELECT 1 FROM subscription_tokens WHERE token_digest=NEW.token_digest)
  OR EXISTS (SELECT 1 FROM legacy_subscription_routes WHERE legacy_token_digest=NEW.token_digest)
  OR EXISTS (SELECT 1 FROM unified_subscription_mappings WHERE source_token_hash=NEW.token_digest)
BEGIN
  SELECT RAISE(ABORT,'P5_TOKEN_CONFLICT');
END;

DROP TABLE IF EXISTS user_subscription_shares;
DROP TABLE IF EXISTS shares;

DELETE FROM system_settings
WHERE key IN (
  'share_settings',
  'shares_d1_ready',
  'next_share_id',
  'shares_schema_version',
  'shares_updated_at'
);

DELETE FROM user_permission_overrides WHERE permission_key = 'share.create';
DELETE FROM permission_defaults WHERE permission_key = 'share.create';
