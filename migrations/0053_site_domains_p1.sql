-- P1 domain lifecycle columns. Additive only.
-- Does not drop panel_domains, subscription_domains, domains, or domain_bindings.
-- Does not rewrite verification_status: retired domains use retired_at so the
-- existing CHECK (pending, verified, failed) stays valid.
-- The migrator runs this file once. A second raw execution fails on duplicate columns.
--
-- Rollback: export domains and domain_verification_challenges first. The new
-- columns can be ignored by an older build. Do not delete domain rows, subscription
-- tokens, or user plans to roll back.

ALTER TABLE domains ADD COLUMN access_scope TEXT NOT NULL DEFAULT 'both'
  CHECK (access_scope IN ('panel', 'subscription', 'both'));

ALTER TABLE domains ADD COLUMN verification_method TEXT NOT NULL DEFAULT 'http'
  CHECK (verification_method IN ('http', 'dns_txt', 'platform', 'unset'));

ALTER TABLE domains ADD COLUMN retired_at TEXT;

ALTER TABLE domains ADD COLUMN last_check_result TEXT;

ALTER TABLE domain_verification_challenges ADD COLUMN method TEXT NOT NULL DEFAULT 'http'
  CHECK (method IN ('http', 'dns_txt', 'platform'));
