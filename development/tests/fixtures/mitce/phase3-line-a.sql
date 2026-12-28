-- Line A contract fixture for running line C tests independently of the 0082 integration.
ALTER TABLE provider_accounts ADD COLUMN auto_provision_enabled INTEGER NOT NULL DEFAULT 0 CHECK (auto_provision_enabled IN (0, 1));

CREATE TABLE provider_templates (
  id TEXT PRIMARY KEY NOT NULL,
  plan_id TEXT REFERENCES plan_definitions(id) ON DELETE SET NULL,
  provider_account_id TEXT NOT NULL REFERENCES provider_accounts(id),
  name TEXT NOT NULL,
  billing_mode TEXT NOT NULL CHECK (billing_mode IN ('plan', 'payg')),
  slots_per_pool INTEGER NOT NULL CHECK (slots_per_pool > 0),
  slot_traffic_bytes INTEGER NOT NULL CHECK (slot_traffic_bytes > 0),
  slot_device_limit INTEGER NOT NULL CHECK (slot_device_limit > 0),
  candidate_regions TEXT NOT NULL CHECK (json_valid(candidate_regions) AND json_type(candidate_regions) = 'array'),
  protocol_id TEXT NOT NULL,
  speed_option_id TEXT NOT NULL,
  ip_option_id TEXT NOT NULL,
  pool_budget_cents INTEGER NOT NULL CHECK (pool_budget_cents >= 0 AND (billing_mode <> 'payg' OR pool_budget_cents > 0)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE provider_pools (
  id TEXT PRIMARY KEY NOT NULL,
  provider_account_id TEXT NOT NULL REFERENCES provider_accounts(id),
  template_id TEXT NOT NULL REFERENCES provider_templates(id),
  billing_mode TEXT NOT NULL CHECK (billing_mode IN ('plan', 'payg')),
  workspace_number TEXT,
  status TEXT NOT NULL CHECK (status IN ('provisioning', 'active', 'paused', 'exhausted', 'closed', 'failed')),
  slot_capacity INTEGER NOT NULL CHECK (slot_capacity > 0),
  allowance_bytes INTEGER NOT NULL CHECK (allowance_bytes > 0),
  used_bytes INTEGER NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
  monthly_cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (monthly_cost_cents >= 0),
  renew_status TEXT NOT NULL DEFAULT 'manual' CHECK (renew_status IN ('auto', 'manual', 'cancelled')),
  cycle_start_at TEXT,
  cycle_end_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE provider_slots (
  id TEXT PRIMARY KEY NOT NULL,
  pool_id TEXT NOT NULL REFERENCES provider_pools(id),
  template_id TEXT NOT NULL REFERENCES provider_templates(id),
  user_id TEXT NOT NULL,
  user_plan_instance_id TEXT REFERENCES user_plans(id) ON DELETE SET NULL,
  region TEXT NOT NULL,
  network_number TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'provisioning', 'active', 'paused', 'expired', 'released', 'failed')),
  traffic_quota_bytes INTEGER NOT NULL CHECK (traffic_quota_bytes > 0),
  device_limit INTEGER NOT NULL CHECK (device_limit > 0),
  used_bytes INTEGER NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
  cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
  expires_at TEXT,
  last_synced_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE provider_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('provision_slot', 'pause_slot', 'resume_slot', 'release_slot', 'migrate_slot', 'rotate_slot', 'refresh_nodes', 'refresh_usage', 'create_pool')),
  slot_id TEXT REFERENCES provider_slots(id),
  pool_id TEXT REFERENCES provider_pools(id),
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error TEXT,
  payload TEXT NOT NULL CHECK (json_valid(payload) AND json_type(payload) = 'object'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX provider_templates_account ON provider_templates(provider_account_id, plan_id);
CREATE INDEX provider_pools_account ON provider_pools(provider_account_id, status, billing_mode);
CREATE UNIQUE INDEX provider_pools_workspace ON provider_pools(provider_account_id, workspace_number) WHERE workspace_number IS NOT NULL;
CREATE INDEX provider_slots_pool ON provider_slots(pool_id, status);
CREATE UNIQUE INDEX provider_slots_live_instance ON provider_slots(user_plan_instance_id)
  WHERE user_plan_instance_id IS NOT NULL AND status IN ('pending', 'provisioning', 'active', 'paused');
CREATE INDEX provider_jobs_queue ON provider_jobs(status, kind, updated_at);
CREATE UNIQUE INDEX provider_jobs_slot_inflight ON provider_jobs(slot_id)
  WHERE slot_id IS NOT NULL AND status IN ('queued', 'running');
CREATE INDEX provider_jobs_pool ON provider_jobs(pool_id, kind, status);
