-- P2 brand assets. Adds site_assets and the brand columns on the site_settings
-- singleton. It does not add maintenance columns, and it does not drop or
-- rewrite panel_domains, subscription_domains, domains, or domain_bindings.
--
-- The migrator runs this file once. A second raw execution fails on the new
-- columns. CREATE TABLE uses IF NOT EXISTS so the asset table itself can be
-- replayed, but the ALTER statements cannot.
--
-- Rollback: export site_assets and site_settings first. An older build can
-- ignore the new columns and the new table. Do not delete subscription tokens,
-- user plans, or domain rows to roll back. Brand bytes live in KV under
-- site-asset:<hash>; leaving those keys in place is safe.

CREATE TABLE IF NOT EXISTS site_assets (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) BETWEEN 12 AND 80 AND id GLOB 'ast_[0-9a-f]*'
  ),
  storage_key TEXT NOT NULL UNIQUE CHECK (
    length(storage_key) BETWEEN 16 AND 128 AND storage_key GLOB 'site-asset:[0-9a-f]*'
  ),
  mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/webp')),
  size INTEGER NOT NULL CHECK (size > 0 AND size <= 2097152),
  hash TEXT NOT NULL CHECK (length(hash) = 64 AND hash GLOB '[0-9a-f]*'),
  created_at TEXT NOT NULL,
  retain_until TEXT NOT NULL,
  cleanup_claim TEXT
);

CREATE INDEX IF NOT EXISTS site_assets_retention ON site_assets(retain_until);

ALTER TABLE site_settings ADD COLUMN logo_asset_id TEXT;

ALTER TABLE site_settings ADD COLUMN logo_dark_asset_id TEXT;

ALTER TABLE site_settings ADD COLUMN favicon_asset_id TEXT;

ALTER TABLE site_settings ADD COLUMN accent_color TEXT NOT NULL DEFAULT '' CHECK (
  accent_color = '' OR (
    length(accent_color) = 7 AND accent_color GLOB '#[0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]'
  )
);

ALTER TABLE site_settings ADD COLUMN support_url TEXT NOT NULL DEFAULT '' CHECK (length(support_url) <= 300);

ALTER TABLE site_settings ADD COLUMN contact_email TEXT NOT NULL DEFAULT '' CHECK (length(contact_email) <= 254);

ALTER TABLE site_settings ADD COLUMN footer_text TEXT NOT NULL DEFAULT '' CHECK (length(footer_text) <= 300);

ALTER TABLE site_settings ADD COLUMN default_locale TEXT NOT NULL DEFAULT 'zh-CN' CHECK (
  length(default_locale) BETWEEN 2 AND 16
);

ALTER TABLE site_settings ADD COLUMN indexing_enabled INTEGER NOT NULL DEFAULT 0 CHECK (
  indexing_enabled IN (0, 1)
);
