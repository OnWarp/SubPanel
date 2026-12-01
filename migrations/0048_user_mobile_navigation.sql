CREATE TABLE user_navigation_settings (
  key TEXT PRIMARY KEY NOT NULL CHECK (key = 'user_mobile_navigation'),
  schema_version INTEGER NOT NULL CHECK (schema_version > 0),
  items_json TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
