-- F13 security fix: server-side single-session revocation. Every newly issued
-- signed session token carries a random session id (sid); logging out records
-- that id here so a copied cookie stops working immediately instead of staying
-- valid until expiry. The account-level session_version stays the global
-- revocation boundary (logout-all, password change, recycle/restore).
CREATE TABLE revoked_sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  revoked_at TEXT NOT NULL
);

CREATE INDEX idx_revoked_sessions_user ON revoked_sessions (user_id);
