-- Delegation metadata survives account removal for audit correlation.
-- audit_logs is shared. Only the cleanup job has no equivalent existing queue.
CREATE TABLE mcp_grants (
  id TEXT PRIMARY KEY NOT NULL,
  admin_id TEXT NOT NULL,
  session_version INTEGER NOT NULL,
  client_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  permissions TEXT NOT NULL CHECK (json_valid(permissions) AND json_type(permissions) = 'array'),
  resource_scope TEXT NOT NULL CHECK (json_valid(resource_scope) AND json_type(resource_scope) = 'object'),
  include_future INTEGER NOT NULL DEFAULT 0 CHECK (include_future IN (0, 1)),
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER,
  paused_at INTEGER,
  revoked_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX mcp_grants_admin ON mcp_grants(admin_id, created_at DESC);

CREATE TABLE mcp_authorization_codes (
  digest TEXT PRIMARY KEY NOT NULL CHECK (length(digest) = 64),
  grant_id TEXT NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL CHECK (length(code_challenge) = 43),
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);
CREATE INDEX mcp_authorization_codes_expiry ON mcp_authorization_codes(expires_at);

CREATE TABLE mcp_tokens (
  digest TEXT PRIMARY KEY NOT NULL CHECK (length(digest) = 64),
  grant_id TEXT NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);
CREATE INDEX mcp_tokens_grant ON mcp_tokens(grant_id);

CREATE TABLE mcp_approvals (
  id TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
  action_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  parameter_digest TEXT NOT NULL CHECK (length(parameter_digest) = 64),
  target_version TEXT NOT NULL,
  grant_revision INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  approved_at INTEGER,
  approved_by TEXT,
  consumed_at INTEGER,
  CHECK ((approved_at IS NULL) = (approved_by IS NULL)),
  CHECK (consumed_at IS NULL OR approved_at IS NOT NULL)
);
CREATE INDEX mcp_approvals_grant ON mcp_approvals(grant_id, expires_at);

CREATE TABLE mcp_idempotency (
  grant_id TEXT NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
  action_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  request_digest TEXT NOT NULL CHECK (length(request_digest) = 64),
  result TEXT CHECK (result IS NULL OR json_valid(result)),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (grant_id, action_id, request_key)
);
CREATE INDEX mcp_idempotency_expiry ON mcp_idempotency(expires_at);

CREATE TABLE mcp_cleanup_jobs (
  id TEXT PRIMARY KEY NOT NULL REFERENCES mcp_approvals(id),
  target_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'completed', 'failed')),
  cursor TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  lease_expires_at INTEGER,
  failure_code TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX mcp_cleanup_jobs_due ON mcp_cleanup_jobs(state, next_attempt_at);
