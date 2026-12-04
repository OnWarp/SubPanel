-- P0 site settings. Adds a singleton configuration row and a domain migration
-- ledger. It does not create site_assets (brand files are not part of P0).
-- It does not drop, rename, or rewrite panel_domains, subscription_domains,
-- domains, domain_bindings, or the legacy system_settings keys
-- primary_panel_domain_id, primary_subscription_domain_id, and share_settings.
--
-- Rollback: before applying any down script, export snapshots of
--   system_settings (at least primary_panel_domain_id, primary_subscription_domain_id,
--   domain_restriction_enabled, share_settings)
--   panel_domains, subscription_domains, domains, domain_bindings
--   site_settings, site_domain_migrations
-- Restore those snapshots to roll back. Do not delete subscription tokens,
-- user plans, or the legacy domain rows. A build that only understands the
-- legacy tables keeps working because those tables stay in place.
--
-- Re-running this file is safe: CREATE/INDEX use IF NOT EXISTS, inserts use
-- INSERT OR IGNORE, and the base-path backfill only touches the untouched
-- version-1 row.

CREATE TABLE IF NOT EXISTS site_settings (
  id TEXT PRIMARY KEY NOT NULL CHECK (id = 'default'),
  site_name TEXT NOT NULL DEFAULT 'SubPanel' CHECK (length(site_name) BETWEEN 1 AND 64),
  site_short_name TEXT NOT NULL DEFAULT '' CHECK (length(site_short_name) <= 24),
  site_description TEXT NOT NULL DEFAULT '' CHECK (length(site_description) <= 300),
  primary_domain_id TEXT,
  subscription_domain_id TEXT,
  base_path TEXT NOT NULL DEFAULT '' CHECK (
    base_path = ''
    OR (
      length(base_path) BETWEEN 1 AND 128
      AND base_path LIKE '/%'
      AND substr(base_path, -1) != '/'
      AND base_path NOT LIKE '%//%'
      AND base_path NOT LIKE '%..%'
      AND base_path NOT LIKE '%?%'
      AND base_path NOT LIKE '%#%'
      AND base_path NOT LIKE '% %'
      AND base_path NOT LIKE '%\%'
    )
  ),
  protocol TEXT NOT NULL DEFAULT 'https' CHECK (protocol IN ('http', 'https')),
  -- Comma-separated exact peer addresses. Empty means forwarded host headers
  -- are ignored. Not part of the P0 settings API.
  trusted_proxies TEXT NOT NULL DEFAULT '' CHECK (length(trusted_proxies) <= 1024),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_domain_migrations (
  id TEXT PRIMARY KEY NOT NULL,
  hostname TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('panel', 'subscription', 'subscription_base')),
  source_table TEXT NOT NULL,
  source_id TEXT NOT NULL,
  binding_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('migrated', 'pending')),
  protocol TEXT,
  base_path TEXT NOT NULL DEFAULT '',
  proof TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (purpose, source_table, source_id)
);

CREATE INDEX IF NOT EXISTS site_domain_migrations_host
  ON site_domain_migrations(hostname, purpose);

INSERT OR IGNORE INTO site_settings (
  id, site_name, site_short_name, site_description,
  primary_domain_id, subscription_domain_id, base_path, protocol,
  trusted_proxies, version, updated_by, updated_at
)
SELECT
  'default', 'SubPanel', '', '',
  (
    SELECT b.id FROM domain_bindings b
    JOIN domains d ON d.id = b.domain_id
    WHERE b.purpose = 'panel' AND b.is_primary = 1 AND b.enabled = 1
      AND d.verification_status = 'verified' AND d.verified_at IS NOT NULL
    LIMIT 1
  ),
  (
    SELECT b.id FROM domain_bindings b
    JOIN domains d ON d.id = b.domain_id
    WHERE b.purpose = 'subscription' AND b.is_primary = 1 AND b.enabled = 1
      AND d.verification_status = 'verified' AND d.verified_at IS NOT NULL
    LIMIT 1
  ),
  '', 'https', '', 1, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE NOT EXISTS (SELECT 1 FROM site_settings WHERE id = 'default');

-- Proven domains (verified_at set) are recorded as migrated. Everything else
-- stays pending in this ledger only. Live enabled and verification_status
-- columns are left untouched so the current host gate does not change.
INSERT OR IGNORE INTO site_domain_migrations (
  id, hostname, purpose, source_table, source_id, binding_id, status, protocol, base_path, proof, created_at
)
SELECT
  'mig:binding:' || b.purpose || ':' || b.id,
  d.hostname,
  b.purpose,
  'domain_bindings',
  b.id,
  b.id,
  CASE
    WHEN d.verification_status = 'verified' AND d.verified_at IS NOT NULL THEN 'migrated'
    ELSE 'pending'
  END,
  'https',
  '',
  CASE
    WHEN d.verification_status = 'verified' AND d.verified_at IS NOT NULL AND b.enabled = 1 THEN 'verified_enabled'
    WHEN d.verification_status = 'verified' AND d.verified_at IS NOT NULL THEN 'verified_disabled'
    ELSE 'unproven'
  END,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM domain_bindings b
JOIN domains d ON d.id = b.domain_id;

INSERT OR IGNORE INTO site_domain_migrations (
  id, hostname, purpose, source_table, source_id, binding_id, status, protocol, base_path, proof, created_at
)
SELECT
  'mig:panel_domains:' || p.id,
  p.hostname,
  'panel',
  'panel_domains',
  p.id,
  (
    SELECT b.id FROM domain_bindings b
    JOIN domains d ON d.id = b.domain_id
    WHERE d.hostname = p.hostname AND b.purpose = 'panel'
    LIMIT 1
  ),
  CASE WHEN EXISTS (
    SELECT 1 FROM domains d
    WHERE d.hostname = p.hostname AND d.verification_status = 'verified' AND d.verified_at IS NOT NULL
  ) THEN 'migrated' ELSE 'pending' END,
  'https',
  '',
  'panel_domains',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM panel_domains p;

INSERT OR IGNORE INTO site_domain_migrations (
  id, hostname, purpose, source_table, source_id, binding_id, status, protocol, base_path, proof, created_at
)
SELECT
  'mig:subscription_domains:' || s.id,
  s.hostname,
  'subscription',
  'subscription_domains',
  s.id,
  (
    SELECT b.id FROM domain_bindings b
    JOIN domains d ON d.id = b.domain_id
    WHERE d.hostname = s.hostname AND b.purpose = 'subscription'
    LIMIT 1
  ),
  CASE WHEN EXISTS (
    SELECT 1 FROM domains d
    WHERE d.hostname = s.hostname AND d.verification_status = 'verified' AND d.verified_at IS NOT NULL
  ) THEN 'migrated' ELSE 'pending' END,
  'https',
  '',
  'subscription_domains',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM subscription_domains s;

-- Keep a path-bearing or non-https subscription base URL on the ledger even
-- when it cannot be proven. Do not insert a binding for it.
WITH raw AS (
  SELECT trim(json_extract(value, '$.publicBaseUrl')) AS url
  FROM system_settings
  WHERE key = 'share_settings' AND json_valid(value)
),
cut AS (
  SELECT
    CASE
      WHEN lower(url) LIKE 'https://%' THEN 'https'
      WHEN lower(url) LIKE 'http://%' THEN 'http'
      ELSE NULL
    END AS protocol,
    substr(url, instr(lower(url), '://') + 3) AS rest
  FROM raw
  WHERE url IS NOT NULL AND url != '' AND instr(lower(url), '://') > 2
    AND instr(url, ' ') = 0 AND instr(url, '?') = 0 AND instr(url, '#') = 0
),
parts AS (
  SELECT
    protocol,
    CASE WHEN instr(rest, '/') > 0 THEN substr(rest, 1, instr(rest, '/') - 1) ELSE rest END AS hostport,
    CASE WHEN instr(rest, '/') > 0 THEN substr(rest, instr(rest, '/')) ELSE '' END AS path
  FROM cut
  WHERE protocol IS NOT NULL AND instr(rest, '@') = 0
),
parsed AS (
  SELECT
    protocol,
    lower(CASE
      WHEN instr(hostport, ':') > 0 THEN substr(hostport, 1, instr(hostport, ':') - 1)
      ELSE hostport
    END) AS hostname,
    CASE
      WHEN path IN ('', '/') THEN ''
      WHEN path LIKE '/%'
        AND length(path) <= 128
        AND path NOT LIKE '%//%'
        AND path NOT LIKE '%..%'
        AND path NOT LIKE '% %'
        AND path NOT LIKE '%\%'
      THEN rtrim(path, '/')
      ELSE ''
    END AS base_path
  FROM parts
  WHERE hostport != '' AND instr(hostport, '[') = 0
)
INSERT OR IGNORE INTO site_domain_migrations (
  id, hostname, purpose, source_table, source_id, binding_id, status, protocol, base_path, proof, created_at
)
SELECT
  'mig:share_settings:publicBaseUrl',
  hostname,
  'subscription_base',
  'system_settings',
  'share_settings',
  (
    SELECT b.id FROM domain_bindings b
    JOIN domains d ON d.id = b.domain_id
    WHERE b.purpose = 'subscription' AND d.hostname = parsed.hostname
    LIMIT 1
  ),
  CASE WHEN EXISTS (
    SELECT 1 FROM domains d
    WHERE d.hostname = parsed.hostname AND d.verification_status = 'verified' AND d.verified_at IS NOT NULL
  ) THEN 'migrated' ELSE 'pending' END,
  protocol,
  base_path,
  'share_settings.publicBaseUrl',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM parsed
WHERE hostname != '';

-- Copy protocol and base path onto the singleton only when the legacy base
-- URL host is the subscription domain this migration just selected, and only
-- while an administrator has not saved the row. An unproven host stays on
-- the ledger and does not replace the live origin.
WITH raw AS (
  SELECT trim(json_extract(value, '$.publicBaseUrl')) AS url
  FROM system_settings
  WHERE key = 'share_settings' AND json_valid(value)
),
cut AS (
  SELECT
    CASE
      WHEN lower(url) LIKE 'https://%' THEN 'https'
      WHEN lower(url) LIKE 'http://%' THEN 'http'
      ELSE NULL
    END AS protocol,
    substr(url, instr(lower(url), '://') + 3) AS rest
  FROM raw
  WHERE url IS NOT NULL AND url != '' AND instr(lower(url), '://') > 2
    AND instr(url, ' ') = 0 AND instr(url, '?') = 0 AND instr(url, '#') = 0
),
parts AS (
  SELECT
    protocol,
    CASE WHEN instr(rest, '/') > 0 THEN substr(rest, 1, instr(rest, '/') - 1) ELSE rest END AS hostport,
    CASE WHEN instr(rest, '/') > 0 THEN substr(rest, instr(rest, '/')) ELSE '' END AS path
  FROM cut
  WHERE protocol IS NOT NULL AND instr(rest, '@') = 0
),
parsed AS (
  SELECT
    protocol,
    lower(CASE
      WHEN instr(hostport, ':') > 0 THEN substr(hostport, 1, instr(hostport, ':') - 1)
      ELSE hostport
    END) AS hostname,
    CASE
      WHEN path IN ('', '/') THEN ''
      WHEN path LIKE '/%'
        AND length(path) <= 128
        AND path NOT LIKE '%//%'
        AND path NOT LIKE '%..%'
        AND path NOT LIKE '% %'
        AND path NOT LIKE '%\%'
      THEN rtrim(path, '/')
      ELSE ''
    END AS base_path,
    CASE
      WHEN path IN ('', '/') THEN 0
      WHEN path LIKE '/%'
        AND length(path) <= 128
        AND path NOT LIKE '%//%'
        AND path NOT LIKE '%..%'
        AND path NOT LIKE '% %'
        AND path NOT LIKE '%\%'
      THEN 1
      ELSE 0
    END AS path_ok
  FROM parts
  WHERE hostport != '' AND instr(hostport, '[') = 0
)
UPDATE site_settings
SET
  protocol = CASE WHEN (SELECT protocol FROM parsed) = 'http' THEN 'http' ELSE protocol END,
  base_path = CASE
    WHEN (SELECT path_ok FROM parsed) = 1 THEN (SELECT base_path FROM parsed)
    ELSE base_path
  END
WHERE id = 'default'
  AND version = 1
  AND updated_by IS NULL
  AND base_path = ''
  AND protocol = 'https'
  AND EXISTS (
    SELECT 1 FROM parsed
    WHERE hostname != ''
      AND (protocol = 'http' OR path_ok = 1)
      AND hostname = (
        SELECT d.hostname FROM domain_bindings b
        JOIN domains d ON d.id = b.domain_id
        WHERE b.id = site_settings.subscription_domain_id
      )
  );
