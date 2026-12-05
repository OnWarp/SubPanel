CREATE TABLE admin_test_deliveries (
  id TEXT PRIMARY KEY NOT NULL,
  action_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  grant_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('needs_review','sent','failed')),
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
