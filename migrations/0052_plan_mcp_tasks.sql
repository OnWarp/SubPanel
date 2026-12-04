-- Plan delegation: frozen approval snapshots, one-time secret delivery, and batch revoke tasks.
-- Assignment jobs stay on their existing table; the grant link is optional for web submissions.

ALTER TABLE mcp_approvals ADD COLUMN snapshot_json TEXT
  CHECK (snapshot_json IS NULL OR json_valid(snapshot_json));

CREATE TABLE mcp_sensitive_deliveries (
  id TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
  action_id TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX mcp_sensitive_deliveries_expiry ON mcp_sensitive_deliveries(expires_at);

CREATE TABLE mcp_assignment_grants (
  job_id TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
  grant_revision INTEGER NOT NULL
);

CREATE TABLE mcp_plan_tasks (
  id TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT REFERENCES mcp_grants(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind = 'batch_revoke'),
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'completed', 'cancelled')),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at INTEGER NOT NULL
);
CREATE INDEX mcp_plan_tasks_queue ON mcp_plan_tasks(state, created_at);

CREATE TABLE mcp_plan_task_items (
  task_id TEXT NOT NULL REFERENCES mcp_plan_tasks(id) ON DELETE CASCADE,
  instance_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'success', 'failed', 'cancelled')),
  error_code TEXT,
  finished_at INTEGER,
  PRIMARY KEY (task_id, instance_id),
  CHECK ((state = 'failed') = (error_code IS NOT NULL)),
  CHECK ((state = 'queued') = (finished_at IS NULL))
);
