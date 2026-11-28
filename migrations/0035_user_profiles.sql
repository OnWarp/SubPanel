-- For repeatable application, render missing columns with development/render-user-profiles.mjs.
ALTER TABLE users ADD COLUMN display_name TEXT;
ALTER TABLE users ADD COLUMN admin_note TEXT;
ALTER TABLE users ADD COLUMN last_login_at TEXT;
ALTER TABLE users ADD COLUMN profile_version INTEGER NOT NULL DEFAULT 1 CHECK (profile_version > 0);
