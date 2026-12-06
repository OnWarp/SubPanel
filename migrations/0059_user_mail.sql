CREATE TABLE user_mail_preferences (
  user_id TEXT PRIMARY KEY NOT NULL,
  opt_out_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(opt_out_json)),
  updated_at TEXT NOT NULL
);

CREATE TABLE user_mail_outbox (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL,
  item TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','skipped','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL,
  delivered_at INTEGER
);
CREATE INDEX user_mail_outbox_pending ON user_mail_outbox(status, next_attempt_at);
CREATE INDEX user_mail_outbox_user ON user_mail_outbox(user_id, id DESC);
