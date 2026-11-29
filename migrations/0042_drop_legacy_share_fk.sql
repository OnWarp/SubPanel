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
DROP TABLE user_subscription_shares;
ALTER TABLE user_subscription_shares_new RENAME TO user_subscription_shares;
CREATE INDEX unified_shares_owner ON user_subscription_shares(user_id,id);

-- Preserve the historical plan ID and all inbound subscription references.
DROP INDEX subscriptions_plan_id;
ALTER TABLE subscriptions ADD COLUMN historical_plan_id TEXT;
UPDATE subscriptions SET historical_plan_id = plan_id WHERE plan_id IS NOT NULL;
ALTER TABLE subscriptions DROP COLUMN plan_id;
ALTER TABLE subscriptions RENAME COLUMN historical_plan_id TO plan_id;
CREATE INDEX subscriptions_plan_id ON subscriptions(plan_id);

-- Migrated template group links are guarded by the catalog's plan checks.
-- Keep the ordered Delivery assignment guard until its importer is retired.
DROP TRIGGER entitlement_group_in_use;
CREATE TRIGGER entitlement_group_in_use
BEFORE DELETE ON groups
WHEN EXISTS (SELECT 1 FROM subscription_groups WHERE group_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'ENTITLEMENT_GROUP_IN_USE');
END;
