CREATE TABLE provider_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  api_key_encrypted TEXT NOT NULL,
  api_key_tail TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'untested' CHECK (status IN ('untested', 'connected', 'failed')),
  last_tested_at TEXT,
  last_test_message TEXT,
  balance_micro_usd INTEGER,
  workspace_count INTEGER,
  created_at TEXT NOT NULL
);
