CREATE TABLE catalog_refresh_jobs (
  id TEXT PRIMARY KEY,
  trigger TEXT NOT NULL CHECK (trigger IN ('manual', 'scheduled')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'success', 'partial', 'failed', 'interrupted', 'empty')),
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  lease_until TEXT NOT NULL,
  working INTEGER NOT NULL DEFAULT 0 CHECK (working IN (0, 1)),
  error_code TEXT
);

CREATE UNIQUE INDEX catalog_refresh_jobs_active ON catalog_refresh_jobs ((1))
  WHERE status IN ('queued', 'running');
CREATE INDEX catalog_refresh_jobs_created ON catalog_refresh_jobs(created_at DESC, id DESC);
CREATE INDEX catalog_refresh_jobs_finished ON catalog_refresh_jobs(finished_at DESC) WHERE started_at IS NOT NULL;
CREATE INDEX catalog_refresh_jobs_success ON catalog_refresh_jobs(finished_at DESC) WHERE status = 'success';
CREATE INDEX catalog_refresh_jobs_unstarted ON catalog_refresh_jobs(finished_at DESC) WHERE started_at IS NULL AND finished_at IS NOT NULL;

CREATE TABLE catalog_refresh_requests (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES catalog_refresh_jobs(id)
);

CREATE TABLE catalog_refresh_items (
  job_id TEXT NOT NULL REFERENCES catalog_refresh_jobs(id),
  source_id TEXT NOT NULL,
  name TEXT NOT NULL,
  in_scope INTEGER NOT NULL CHECK (in_scope IN (0, 1)),
  outcome TEXT CHECK (outcome IN ('success', 'failed', 'skipped')),
  error_code TEXT,
  duration_ms INTEGER,
  data_state TEXT CHECK (data_state IN ('updated', 'retained', 'no_data')),
  added INTEGER,
  updated INTEGER,
  removed INTEGER,
  PRIMARY KEY (job_id, source_id)
);

-- Keep linked attempts even when the existing source history rolls over.
CREATE TABLE catalog_refresh_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES catalog_refresh_jobs(id),
  source_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('success', 'failed', 'cancelled')),
  retry INTEGER NOT NULL CHECK (retry IN (0, 1)),
  error_code TEXT
);
CREATE INDEX catalog_refresh_attempts_job ON catalog_refresh_attempts(job_id, started_at DESC);

CREATE INDEX user_plans_active_expiry ON user_plans(expires_at) WHERE status = 'active';
