CREATE TABLE p5_plan_snapshots (
  id TEXT PRIMARY KEY NOT NULL,
  plan_id TEXT NOT NULL REFERENCES plan_definitions(id) ON DELETE RESTRICT,
  definition_version INTEGER NOT NULL CHECK (typeof(definition_version)='integer' AND definition_version>0),
  template_version_id TEXT REFERENCES entitlement_template_versions(id) ON DELETE RESTRICT,
  config_json TEXT NOT NULL CHECK (json_valid(config_json)),
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer')
);
CREATE INDEX p5_plan_snapshots_plan_version ON p5_plan_snapshots(plan_id, definition_version);
CREATE INDEX p5_plan_snapshots_template ON p5_plan_snapshots(template_version_id);
CREATE TRIGGER p5_plan_snapshots_no_update BEFORE UPDATE ON p5_plan_snapshots
BEGIN
  SELECT RAISE(ABORT, 'P5 snapshots are immutable');
END;
CREATE TRIGGER p5_plan_snapshots_no_delete BEFORE DELETE ON p5_plan_snapshots
BEGIN
  SELECT RAISE(ABORT, 'P5 snapshots are immutable');
END;
CREATE TRIGGER p5_plan_snapshots_no_replace BEFORE INSERT ON p5_plan_snapshots
WHEN EXISTS (SELECT 1 FROM p5_plan_snapshots WHERE id=NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'P5 snapshots are immutable');
END;

CREATE TABLE p5_redeem_batches (
  id TEXT PRIMARY KEY NOT NULL,
  plan_snapshot_id TEXT NOT NULL REFERENCES p5_plan_snapshots(id) ON DELETE RESTRICT,
  purpose TEXT NOT NULL CHECK (purpose IN ('create','renew','traffic')),
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer'),
  disabled_at INTEGER CHECK (disabled_at IS NULL OR (typeof(disabled_at)='integer' AND disabled_at>=created_at)),
  renew_months INTEGER,
  CHECK ((purpose='renew' AND typeof(renew_months)='integer' AND renew_months BETWEEN 1 AND 36)
    OR (purpose<>'renew' AND renew_months IS NULL))
);
CREATE INDEX p5_redeem_batches_purpose_created ON p5_redeem_batches(purpose, created_at, id);
CREATE INDEX p5_redeem_batches_snapshot ON p5_redeem_batches(plan_snapshot_id);
CREATE INDEX p5_redeem_batches_creator ON p5_redeem_batches(created_by);

CREATE TABLE p5_redemption_effects (
  redemption_id TEXT PRIMARY KEY NOT NULL REFERENCES redemptions(id) ON DELETE RESTRICT,
  target_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('renew','traffic')),
  request_fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer'),
  before_expiry INTEGER CHECK (before_expiry IS NULL OR typeof(before_expiry)='integer'),
  after_expiry INTEGER CHECK (after_expiry IS NULL OR typeof(after_expiry)='integer'),
  FOREIGN KEY (target_id, user_id) REFERENCES user_plans(id, user_id) ON DELETE RESTRICT
);
CREATE INDEX p5_redemption_effects_target_created ON p5_redemption_effects(target_id, created_at);

ALTER TABLE user_plans ADD COLUMN p5_snapshot_id TEXT REFERENCES p5_plan_snapshots(id) ON DELETE RESTRICT;
CREATE INDEX user_plans_p5_snapshot ON user_plans(p5_snapshot_id);
ALTER TABLE redeem_codes ADD COLUMN p5_snapshot_id TEXT REFERENCES p5_plan_snapshots(id) ON DELETE RESTRICT;
CREATE INDEX redeem_codes_p5_snapshot ON redeem_codes(p5_snapshot_id);
ALTER TABLE redeem_codes ADD COLUMN p5_batch_id TEXT REFERENCES p5_redeem_batches(id) ON DELETE RESTRICT;
CREATE INDEX redeem_codes_p5_batch ON redeem_codes(p5_batch_id);
ALTER TABLE redemptions ADD COLUMN request_fingerprint TEXT;
