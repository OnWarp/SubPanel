CREATE TABLE catalog_refresh_retry_operations (
  job_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  id TEXT NOT NULL UNIQUE,
  started_at TEXT NOT NULL,
  PRIMARY KEY (job_id, source_id),
  FOREIGN KEY (job_id, source_id) REFERENCES catalog_refresh_items(job_id, source_id)
);

CREATE INDEX catalog_refresh_attempts_source_retry
  ON catalog_refresh_attempts(job_id, source_id, started_at DESC, id DESC) WHERE retry=1;
