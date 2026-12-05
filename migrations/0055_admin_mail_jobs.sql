CREATE TABLE admin_mail_jobs (
  id TEXT PRIMARY KEY NOT NULL REFERENCES mail_broadcasts(id) ON DELETE CASCADE,
  grant_id TEXT,
  grant_revision INTEGER,
  actor_id TEXT NOT NULL,
  session_version INTEGER NOT NULL,
  template_subject TEXT NOT NULL,
  template_body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE admin_mail_items (
  job_id TEXT NOT NULL REFERENCES admin_mail_jobs(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  recipient_digest TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','needs_review','cancelled')),
  started_at INTEGER,
  PRIMARY KEY (job_id,user_id)
);
CREATE INDEX admin_mail_items_dispatch ON admin_mail_items(status,job_id,user_id);
