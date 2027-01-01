ALTER TABLE admin_sessions ADD COLUMN device TEXT;
ALTER TABLE admin_sessions ADD COLUMN browser TEXT;
ALTER TABLE admin_sessions ADD COLUMN os TEXT;
ALTER TABLE admin_sessions ADD COLUMN ip TEXT;
ALTER TABLE admin_sessions ADD COLUMN country TEXT;
ALTER TABLE admin_sessions ADD COLUMN city TEXT;
ALTER TABLE admin_sessions ADD COLUMN last_active_at INTEGER;

CREATE INDEX admin_sessions_expiry ON admin_sessions(expires_at);

CREATE TABLE admin_login_history (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  occurred_at INTEGER NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('success', 'invalid_credentials', 'disabled', 'rate_limited')),
  device TEXT,
  browser TEXT,
  os TEXT,
  ip TEXT,
  country TEXT,
  city TEXT
);

CREATE INDEX admin_login_history_user_time ON admin_login_history(user_id, occurred_at DESC);
CREATE INDEX admin_login_history_time ON admin_login_history(occurred_at);
