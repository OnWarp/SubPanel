CREATE TABLE IF NOT EXISTS readiness_alert_state (
  signal TEXT PRIMARY KEY NOT NULL,
  unhealthy INTEGER NOT NULL CHECK (unhealthy IN (0,1)),
  notified_unhealthy INTEGER NOT NULL DEFAULT 0 CHECK (notified_unhealthy IN (0,1)),
  observed_at INTEGER NOT NULL,
  changed_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0
);
