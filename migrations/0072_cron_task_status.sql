CREATE TABLE IF NOT EXISTS cron_task_status (
  task TEXT PRIMARY KEY NOT NULL,
  scheduled_at INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  first_scheduled_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('running','idle','success','failed')),
  error_code TEXT,
  last_success_at INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);
