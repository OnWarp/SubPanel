CREATE TABLE notification_connections (
  id TEXT PRIMARY KEY NOT NULL,
  channel TEXT NOT NULL,
  name TEXT NOT NULL,
  secret_ref TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  verified_at INTEGER,
  credential_hash TEXT,
  bot_identity TEXT
);

CREATE TABLE notification_targets (
  id TEXT PRIMARY KEY NOT NULL,
  connection_id TEXT NOT NULL REFERENCES notification_connections(id),
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  address_version INTEGER NOT NULL DEFAULT 1,
  verified_at INTEGER,
  verified_connection_version INTEGER
);

CREATE TABLE notification_rules (
  target_id TEXT NOT NULL REFERENCES notification_targets(id),
  event_key TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'any',
  mode TEXT NOT NULL DEFAULT 'immediate' CHECK (mode IN ('immediate','cooldown','digest')),
  interval_minutes INTEGER NOT NULL DEFAULT 0,
  time_zone TEXT NOT NULL DEFAULT 'UTC',
  template_version INTEGER NOT NULL DEFAULT 1,
  template TEXT,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  PRIMARY KEY (target_id, event_key)
);

CREATE TABLE notification_outbox (
  id INTEGER PRIMARY KEY,
  target_id TEXT NOT NULL REFERENCES notification_targets(id),
  event_id TEXT NOT NULL,
  event_key TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  connection_version INTEGER NOT NULL,
  address_version INTEGER NOT NULL,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  lease_until INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  delivered_at INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','cancelled'))
);

CREATE INDEX notification_outbox_target ON notification_outbox(target_id, id DESC);
CREATE INDEX notification_outbox_pending ON notification_outbox(status, next_attempt_at);

CREATE TABLE notification_digest_batches (
  id INTEGER PRIMARY KEY,
  target_id TEXT NOT NULL REFERENCES notification_targets(id),
  event_key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  window_end INTEGER NOT NULL,
  event_count INTEGER NOT NULL DEFAULT 0,
  sealed_at INTEGER,
  outbox_id INTEGER REFERENCES notification_outbox(id),
  UNIQUE (target_id, event_key, window_start)
);
