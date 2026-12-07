-- Unified notification center (P1 core schema). Complements the legacy
-- notification_* tables from 0045/0059, which stay untouched until the P4
-- switch; no legacy producer is repointed in P1.
--
-- Registry tables (channels, policies, templates, preferences, bindings) hold
-- configuration. Event tables (notification_events, notifications,
-- notification_deliveries, notification_delivery_attempts,
-- notification_read_states) hold the outbox and inbox.

CREATE TABLE notification_channels (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  capabilities TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(capabilities)),
  config TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config)),
  updated_at TEXT NOT NULL
);

CREATE TABLE notification_policies (
  event_id TEXT NOT NULL,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id),
  mode TEXT NOT NULL CHECK (mode IN ('disabled', 'opt_in', 'opt_out', 'required')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (event_id, channel_id)
);

CREATE TABLE notification_templates (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  channel_id TEXT NOT NULL DEFAULT '*',
  locale TEXT NOT NULL DEFAULT 'zh-CN',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  subject TEXT,
  body TEXT NOT NULL,
  variables TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(variables)),
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (event_id, channel_id, locale, version)
);

CREATE TABLE notification_preferences (
  user_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id),
  mode TEXT NOT NULL CHECK (mode IN ('opt_in', 'opt_out')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, event_id, channel_id)
);

CREATE TABLE notification_bindings (
  user_id TEXT NOT NULL,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id),
  address TEXT NOT NULL,
  verified_at TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, channel_id)
);

-- Emitted business events; idempotency_key dedupes replays of one occurrence.
CREATE TABLE notification_events (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  occurred_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX notification_events_key ON notification_events(event_key, id);

-- One notification per (event, recipient); channels fan out from it.
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES notification_events(id),
  recipient_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (event_id, recipient_id)
);
CREATE INDEX notifications_recipient ON notifications(recipient_id, id DESC);

-- Per-channel delivery task. The template version is pinned at creation so a
-- later template edit only affects newly created tasks.
CREATE TABLE notification_deliveries (
  id TEXT PRIMARY KEY,
  notification_id TEXT NOT NULL REFERENCES notifications(id),
  channel_id TEXT NOT NULL REFERENCES notification_channels(id),
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'sent', 'retry_wait', 'failed', 'skipped', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  next_attempt_at INTEGER NOT NULL,
  lease_until INTEGER,
  template_id TEXT NOT NULL,
  template_version INTEGER NOT NULL,
  locale TEXT NOT NULL DEFAULT 'zh-CN',
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (notification_id, channel_id)
);
CREATE INDEX notification_deliveries_pending ON notification_deliveries(status, next_attempt_at);
CREATE INDEX notification_deliveries_channel ON notification_deliveries(channel_id, status, id);

CREATE TABLE notification_delivery_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  delivery_id TEXT NOT NULL REFERENCES notification_deliveries(id),
  attempt INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('sent', 'retry', 'failed', 'skipped')),
  error TEXT,
  attempted_at INTEGER NOT NULL
);
CREATE INDEX notification_delivery_attempts_delivery ON notification_delivery_attempts(delivery_id, id);

CREATE TABLE notification_read_states (
  notification_id TEXT NOT NULL REFERENCES notifications(id),
  user_id TEXT NOT NULL,
  read_at INTEGER NOT NULL,
  PRIMARY KEY (notification_id, user_id)
);
CREATE INDEX notification_read_states_user ON notification_read_states(user_id, read_at DESC);

-- Seed the two P1 channel providers. Both start disabled: a newly registered
-- channel never delivers until an administrator enables it explicitly.
INSERT INTO notification_channels (id, title, enabled, capabilities, config, updated_at) VALUES
  ('inapp', '站内通知', 0, '{"inbox":true,"html":true}', '{}', '2026-12-07T00:00:00.000Z'),
  ('email', '邮件', 0, '{"subject":true,"text":true,"html":true,"test":true}', '{}', '2026-12-07T00:00:00.000Z');

-- Default policy matrix for the events implemented at P0: business events
-- default to opt_out (deliver unless the user opts out) on both channels.
INSERT INTO notification_policies (event_id, channel_id, mode, updated_at) VALUES
  ('plan.created', 'inapp', 'opt_out', '2026-12-07T00:00:00.000Z'),
  ('plan.created', 'email', 'opt_out', '2026-12-07T00:00:00.000Z'),
  ('user.registered', 'inapp', 'opt_out', '2026-12-07T00:00:00.000Z'),
  ('user.registered', 'email', 'opt_out', '2026-12-07T00:00:00.000Z'),
  ('user_plan.assigned', 'inapp', 'opt_out', '2026-12-07T00:00:00.000Z'),
  ('user_plan.assigned', 'email', 'opt_out', '2026-12-07T00:00:00.000Z'),
  ('user_plan.redeemed', 'inapp', 'opt_out', '2026-12-07T00:00:00.000Z'),
  ('user_plan.redeemed', 'email', 'opt_out', '2026-12-07T00:00:00.000Z'),
  ('user_plan.revoked', 'inapp', 'opt_out', '2026-12-07T00:00:00.000Z'),
  ('user_plan.revoked', 'email', 'opt_out', '2026-12-07T00:00:00.000Z'),
  ('user_plan.expiring', 'inapp', 'opt_out', '2026-12-07T00:00:00.000Z'),
  ('user_plan.expiring', 'email', 'opt_out', '2026-12-07T00:00:00.000Z');

-- Version 1 templates. Main templates (channel '*') plus email overrides for
-- the mail-backed events; bodies mirror the legacy hard-coded copy.
INSERT INTO notification_templates (id, event_id, channel_id, locale, version, subject, body, variables, updated_at) VALUES
  ('tpl_plan_created_main_zh_v1', 'plan.created', '*', 'zh-CN', 1, NULL,
   '套餐创建 · {{time}}\n套餐「{{planName}}」（{{planId}}）已创建。',
   '["time","planName","planId"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_user_registered_main_zh_v1', 'user.registered', '*', 'zh-CN', 1, NULL,
   '用户注册 · {{time}}\n用户 {{username}} 通过 {{registrationMethod}} 注册成功。',
   '["time","username","registrationMethod"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_user_plan_assigned_main_zh_v1', 'user_plan.assigned', '*', 'zh-CN', 1, NULL,
   '已发放套餐「{{planName}}」。{{expiresAt}}',
   '["time","planId","planName","expiresAt"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_user_plan_assigned_email_zh_v1', 'user_plan.assigned', 'email', 'zh-CN', 1,
   '已发放套餐：{{planName}}',
   '管理员已向你发放套餐「{{planName}}」。{{expiresAt}}',
   '["time","planId","planName","expiresAt"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_user_plan_redeemed_main_zh_v1', 'user_plan.redeemed', '*', 'zh-CN', 1, NULL,
   '兑换套餐成功「{{planName}}」。{{expiresAt}}',
   '["time","planId","planName","expiresAt"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_user_plan_redeemed_email_zh_v1', 'user_plan.redeemed', 'email', 'zh-CN', 1,
   '兑换套餐成功：{{planName}}',
   '你已成功兑换套餐「{{planName}}」。{{expiresAt}}',
   '["time","planId","planName","expiresAt"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_user_plan_revoked_main_zh_v1', 'user_plan.revoked', '*', 'zh-CN', 1, NULL,
   '套餐「{{planName}}」已被管理员撤销。',
   '["time","planId","planName","expiresAt"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_user_plan_revoked_email_zh_v1', 'user_plan.revoked', 'email', 'zh-CN', 1,
   '套餐已撤销：{{planName}}',
   '你的套餐「{{planName}}」已被管理员撤销。',
   '["time","planId","planName","expiresAt"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_user_plan_expiring_main_zh_v1', 'user_plan.expiring', '*', 'zh-CN', 1, NULL,
   '套餐「{{planName}}」即将到期。{{expiresAt}}',
   '["time","planId","planName","expiresAt"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_user_plan_expiring_email_zh_v1', 'user_plan.expiring', 'email', 'zh-CN', 1,
   '套餐即将到期：{{planName}}',
   '你的套餐「{{planName}}」即将到期。{{expiresAt}}',
   '["time","planId","planName","expiresAt"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_account_verification_main_zh_v1', 'account.verification', '*', 'zh-CN', 1, NULL,
   '你的验证码是 {{code}}（{{purpose}}），10 分钟内有效。',
   '["time","username","code","purpose"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_account_verification_email_zh_v1', 'account.verification', 'email', 'zh-CN', 1,
   'SubPanel 验证码 / Verification code',
   '你好，你的验证码是 {{code}}。用途：{{purpose}}。验证码 10 分钟内有效，请勿告诉任何人。',
   '["time","username","code","purpose"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_account_password_reset_main_zh_v1', 'account.password_reset', '*', 'zh-CN', 1, NULL,
   '你的密码重置验证码是 {{code}}，10 分钟内有效。',
   '["time","username","code"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_account_password_reset_email_zh_v1', 'account.password_reset', 'email', 'zh-CN', 1,
   'SubPanel 密码重置 / Password reset',
   '你好，你的密码重置验证码是 {{code}}。验证码 10 分钟内有效，请勿告诉任何人。',
   '["time","username","code"]', '2026-12-07T00:00:00.000Z');
