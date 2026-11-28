CREATE TABLE IF NOT EXISTS permission_defaults (
  permission_key TEXT PRIMARY KEY NOT NULL,
  effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
);

CREATE TABLE IF NOT EXISTS user_permission_overrides (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_key TEXT NOT NULL REFERENCES permission_defaults(permission_key) ON DELETE RESTRICT,
  effect TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, permission_key)
);
CREATE INDEX IF NOT EXISTS user_permission_overrides_key ON user_permission_overrides(permission_key);

CREATE TABLE IF NOT EXISTS user_permission_versions (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 0)
);

CREATE TABLE IF NOT EXISTS username_history (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  old_username TEXT NOT NULL,
  new_username TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  changed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS username_history_user ON username_history(user_id, id);

INSERT INTO permission_defaults(permission_key,effect,updated_at)
VALUES ('share.create','allow',CURRENT_TIMESTAMP),
       ('knowledge.read','allow',CURRENT_TIMESTAMP),
       ('app.download','allow',CURRENT_TIMESTAMP),
       ('profile.change_username','deny',CURRENT_TIMESTAMP),
       ('subscription.access','deny',CURRENT_TIMESTAMP),
       ('subscription.redeem','deny',CURRENT_TIMESTAMP),
       ('subscription.reset_token','deny',CURRENT_TIMESTAMP)
ON CONFLICT(permission_key) DO NOTHING;
