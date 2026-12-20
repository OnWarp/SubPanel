-- Client app install links (Roye, 2026-12-20): an administrator curates names,
-- platforms and install URLs so a signed-in user can tap once and install.
-- URLs are stored exactly as entered; the protocol whitelist (https and the
-- iOS itms-services manifest scheme) is enforced by the API, not by the table.
-- No seed rows: every link is added by an administrator after deployment.

CREATE TABLE IF NOT EXISTS client_apps (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 128),
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'android', 'windows', 'macos', 'linux', 'generic')),
  url TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 2048),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  icon_url TEXT CHECK (icon_url IS NULL OR length(icon_url) BETWEEN 1 AND 2048),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS client_apps_order ON client_apps(sort_order, id);
CREATE INDEX IF NOT EXISTS client_apps_enabled ON client_apps(enabled);
