-- Unified notification center P3: Telegram channel (one site Bot serves all
-- users). User binding goes through short-lived, one-time, unguessable bind
-- tokens delivered via the Bot's /start deep link; the webhook dedupes by
-- update_id. Bot Token and Webhook Secret live in Worker secrets and are only
-- referenced by name from notification_channels.config — values never enter
-- D1, logs, API responses or the frontend. The channel seeds disabled.

-- One Telegram identity binds at most one site account (chat_id UNIQUE) and
-- one site account binds at most one Telegram identity (user_id PK).
CREATE TABLE IF NOT EXISTS notification_telegram_bindings (
  user_id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL UNIQUE,
  username TEXT,
  first_name TEXT,
  bound_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Bind tokens: only the SHA-256 hash is stored; the raw token is shown once in
-- the deep link. Short-lived and single-use (consumed_at set atomically).
CREATE TABLE IF NOT EXISTS notification_telegram_bind_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notification_telegram_bind_tokens_user
  ON notification_telegram_bind_tokens(user_id, expires_at);

-- Webhook dedupe: one row per Telegram update_id.
CREATE TABLE IF NOT EXISTS notification_telegram_webhook_updates (
  update_id INTEGER PRIMARY KEY,
  received_at INTEGER NOT NULL
);

-- Register the telegram channel provider, disabled by default like every new
-- channel. config holds secret *references* only.
INSERT INTO notification_channels (id, title, enabled, capabilities, config, updated_at) VALUES
  ('telegram', 'Telegram', 0, '{"text":true,"retryAfter":true,"test":true}',
   '{"botTokenRef":"TELEGRAM_BOT_TOKEN","webhookSecretRef":"TELEGRAM_WEBHOOK_SECRET"}', '2026-12-08T00:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

-- Telegram joins the event × channel matrix for every business event with the
-- same default as the other channels (opt_out). Transactional events stay
-- email-only in P3.
INSERT INTO notification_policies (event_id, channel_id, mode, updated_at) VALUES
  ('plan.created', 'telegram', 'opt_out', '2026-12-08T00:00:00.000Z'),
  ('user.registered', 'telegram', 'opt_out', '2026-12-08T00:00:00.000Z'),
  ('user_plan.assigned', 'telegram', 'opt_out', '2026-12-08T00:00:00.000Z'),
  ('user_plan.redeemed', 'telegram', 'opt_out', '2026-12-08T00:00:00.000Z'),
  ('user_plan.revoked', 'telegram', 'opt_out', '2026-12-08T00:00:00.000Z'),
  ('user_plan.expiring', 'telegram', 'opt_out', '2026-12-08T00:00:00.000Z'),
  ('subscription.expiring', 'telegram', 'opt_out', '2026-12-08T00:00:00.000Z'),
  ('mail.broadcast', 'telegram', 'opt_out', '2026-12-08T00:00:00.000Z')
ON CONFLICT(event_id, channel_id) DO NOTHING;
