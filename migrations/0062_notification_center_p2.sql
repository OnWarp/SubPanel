-- Unified notification center P2: producer switch (legacy/shadow/unified),
-- shadow decision log, user locales, two new mail events, and the legacy user
-- mail migration prescribed by docs/notifications/p0-legacy-mapping.md.
--
-- All data migrations are idempotent INSERT ... ON CONFLICT/NOT EXISTS so the
-- file can be re-applied. Legacy tables (user_mail_preferences,
-- user_mail_outbox, mail_templates) are only read, never modified: they stay
-- as the rollback backup until the P4 cleanup.

-- Per (event, channel) producer mode. `legacy` keeps the old pipeline as the
-- only real sender; `shadow` additionally records a unified-policy decision
-- (never sends); `unified` hands the producer to emitNotification and stops
-- the legacy enqueue. Seeded to `shadow` so decisions start accumulating the
-- moment the deploy lands; the old pipeline remains the only sender.
CREATE TABLE IF NOT EXISTS notification_producer_modes (
  event_key TEXT NOT NULL,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id),
  mode TEXT NOT NULL CHECK (mode IN ('legacy', 'shadow', 'unified')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (event_key, channel_id)
);

INSERT INTO notification_producer_modes (event_key, channel_id, mode, updated_at) VALUES
  ('user_plan.assigned', 'email', 'shadow', '2026-12-07T00:00:00.000Z'),
  ('user_plan.redeemed', 'email', 'shadow', '2026-12-07T00:00:00.000Z'),
  ('user_plan.revoked', 'email', 'shadow', '2026-12-07T00:00:00.000Z'),
  ('user_plan.expiring', 'email', 'shadow', '2026-12-07T00:00:00.000Z'),
  ('subscription.expiring', 'email', 'shadow', '2026-12-07T00:00:00.000Z')
ON CONFLICT DO NOTHING;

-- Shadow comparison log (p0-migration-test.md section 1.2). One row per
-- (occurrence, recipient, channel); the unified side never sends in shadow.
CREATE TABLE IF NOT EXISTS notification_shadow_decisions (
  occurrence_key TEXT NOT NULL,
  event_key TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  legacy_decision TEXT NOT NULL CHECK (legacy_decision IN ('send', 'skip')),
  legacy_reason TEXT,
  unified_decision TEXT NOT NULL CHECK (unified_decision IN ('send', 'skip')),
  unified_reason TEXT,
  match INTEGER NOT NULL CHECK (match IN (0, 1)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (occurrence_key, recipient_id, channel_id)
);
CREATE INDEX IF NOT EXISTS notification_shadow_decisions_event
  ON notification_shadow_decisions(event_key, channel_id, created_at);
CREATE INDEX IF NOT EXISTS notification_shadow_decisions_mismatch
  ON notification_shadow_decisions(match, created_at);

-- Per-user notification locale for template resolution.
CREATE TABLE IF NOT EXISTS notification_user_locales (
  user_id TEXT PRIMARY KEY,
  locale TEXT NOT NULL CHECK (locale IN ('zh-CN', 'en-US')),
  updated_at TEXT NOT NULL
);

-- Policies and version 1 templates for the two events that host the migrated
-- mail template keys (p0-legacy-mapping.md sections 2.4 and 3).
INSERT INTO notification_policies (event_id, channel_id, mode, updated_at) VALUES
  ('subscription.expiring', 'inapp', 'opt_out', '2026-12-07T00:00:00.000Z'),
  ('subscription.expiring', 'email', 'opt_out', '2026-12-07T00:00:00.000Z'),
  ('mail.broadcast', 'email', 'opt_out', '2026-12-07T00:00:00.000Z')
ON CONFLICT DO NOTHING;

INSERT INTO notification_templates (id, event_id, channel_id, locale, version, subject, body, variables, updated_at) VALUES
  ('tpl_subscription_expiring_main_zh_v1', 'subscription.expiring', '*', 'zh-CN', 1, NULL,
   '订阅即将到期 · {{time}}\n你的订阅将于 {{expiresAt}} 到期。',
   '["time","username","plan","expiresAt","siteName"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_subscription_expiring_email_zh_v1', 'subscription.expiring', 'email', 'zh-CN', 1,
   '{{siteName}} 订阅即将到期',
   '{{username}}，你的 {{plan}} 订阅将于 {{expiresAt}} 到期。',
   '["time","username","plan","expiresAt","siteName"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_mail_broadcast_main_zh_v1', 'mail.broadcast', '*', 'zh-CN', 1, NULL,
   '{{subject}}\n{{body}}',
   '["time","username","subject","body","siteName"]', '2026-12-07T00:00:00.000Z'),
  ('tpl_mail_broadcast_email_zh_v1', 'mail.broadcast', 'email', 'zh-CN', 1,
   '{{subject}}',
   '{{body}}',
   '["time","username","subject","body","siteName"]', '2026-12-07T00:00:00.000Z')
ON CONFLICT DO NOTHING;

-- ---- legacy user mail preferences -> notification_preferences ---------------
-- opt-out items become (user, event, email, opt_out) rows. No row = subscribed
-- semantics are preserved: users with no opt-outs produce no rows. The legacy
-- table is not modified and remains the rollback backup.
INSERT INTO notification_preferences (user_id, event_id, channel_id, mode, updated_at)
SELECT p.user_id, j.value, 'email', 'opt_out', p.updated_at
FROM user_mail_preferences p
JOIN json_each(p.opt_out_json) j
  ON j.value IN ('user_plan.assigned', 'user_plan.redeemed', 'user_plan.revoked', 'user_plan.expiring')
ON CONFLICT(user_id, event_id, channel_id) DO NOTHING;

-- ---- user_mail_outbox terminal rows -> unified delivery records -----------
-- Archived so the unified delivery log shows the legacy history. Pending /
-- sending rows are left to the legacy consumer (24h expiry window) per
-- p0-migration-test.md; only terminal rows are archived here.
INSERT INTO notification_events (id, event_key, idempotency_key, payload, occurred_at, created_at)
SELECT 'legacy-mail-evt-' || o.id, o.item, 'legacy-user-mail:' || o.id,
  json_set(o.payload, '$.userId', o.user_id), o.created_at, o.created_at
FROM user_mail_outbox o
WHERE o.status IN ('sent', 'failed', 'skipped')
ON CONFLICT(idempotency_key) DO NOTHING;

INSERT INTO notifications (id, event_id, recipient_id, title, body, created_at)
SELECT 'legacy-mail-ntf-' || o.id, 'legacy-mail-evt-' || o.id, o.user_id,
  CASE o.item
    WHEN 'user_plan.assigned' THEN '已发放套餐：' || coalesce(json_extract(o.payload, '$.planName'), '套餐')
    WHEN 'user_plan.redeemed' THEN '兑换套餐成功：' || coalesce(json_extract(o.payload, '$.planName'), '套餐')
    WHEN 'user_plan.revoked' THEN '套餐已撤销：' || coalesce(json_extract(o.payload, '$.planName'), '套餐')
    WHEN 'user_plan.expiring' THEN '套餐即将到期：' || coalesce(json_extract(o.payload, '$.planName'), '套餐')
    ELSE o.item
  END,
  CASE o.item
    WHEN 'user_plan.assigned' THEN '管理员已向你发放套餐「' || coalesce(json_extract(o.payload, '$.planName'), '套餐') || '」。'
    WHEN 'user_plan.redeemed' THEN '你已成功兑换套餐「' || coalesce(json_extract(o.payload, '$.planName'), '套餐') || '」。'
    WHEN 'user_plan.revoked' THEN '你的套餐「' || coalesce(json_extract(o.payload, '$.planName'), '套餐') || '」已被管理员撤销。'
    WHEN 'user_plan.expiring' THEN '你的套餐「' || coalesce(json_extract(o.payload, '$.planName'), '套餐') || '」即将到期。'
    ELSE o.item
  END,
  o.created_at
FROM user_mail_outbox o
WHERE o.status IN ('sent', 'failed', 'skipped')
ON CONFLICT(event_id, recipient_id) DO NOTHING;

INSERT INTO notification_deliveries
  (id, notification_id, channel_id, status, attempts, max_attempts, next_attempt_at,
   template_id, template_version, locale, error, created_at, updated_at)
SELECT 'legacy-mail-dlv-' || o.id, 'legacy-mail-ntf-' || o.id, 'email',
  CASE o.status WHEN 'sent' THEN 'sent' WHEN 'failed' THEN 'failed' ELSE 'skipped' END,
  o.attempts, 5, o.created_at,
  CASE o.item
    WHEN 'user_plan.assigned' THEN 'tpl_user_plan_assigned_email_zh_v1'
    WHEN 'user_plan.redeemed' THEN 'tpl_user_plan_redeemed_email_zh_v1'
    WHEN 'user_plan.revoked' THEN 'tpl_user_plan_revoked_email_zh_v1'
    WHEN 'user_plan.expiring' THEN 'tpl_user_plan_expiring_email_zh_v1'
    ELSE 'tpl_user_plan_assigned_email_zh_v1'
  END,
  1, 'zh-CN',
  CASE WHEN o.status = 'failed' THEN 'legacy user_mail_outbox failure' ELSE NULL END,
  o.created_at, coalesce(o.delivered_at, o.created_at)
FROM user_mail_outbox o
WHERE o.status IN ('sent', 'failed', 'skipped')
ON CONFLICT(notification_id, channel_id) DO NOTHING;

-- ---- mail_templates -> unified template versions --------------------------
-- Each effective legacy row (customized or not) is imported as a new unified
-- version when no identical version exists yet, so the unified renderer
-- matches the legacy content. Legacy variable names are normalised to the
-- unified camelCase set. Idempotent via the content-equality NOT EXISTS.
INSERT INTO notification_templates
  (id, event_id, channel_id, locale, version, subject, body, variables, updated_by, updated_at)
SELECT 'tpl_account_verification_email_import', 'account.verification', 'email', 'zh-CN',
  (SELECT coalesce(max(t.version), 0) + 1 FROM notification_templates t
    WHERE t.event_id = 'account.verification' AND t.channel_id = 'email' AND t.locale = 'zh-CN'),
  replace(m.subject, '{{site_name}}', '{{siteName}}'),
  replace(m.body, '{{site_name}}', '{{siteName}}'),
  '["time","username","code","purpose","siteName"]', 'legacy-mail-template-migration', '2026-12-07T00:00:00.000Z'
FROM mail_templates m
WHERE m.key = 'verification'
  AND NOT EXISTS (SELECT 1 FROM notification_templates t
    WHERE t.event_id = 'account.verification' AND t.channel_id = 'email' AND t.locale = 'zh-CN'
      AND t.subject = replace(m.subject, '{{site_name}}', '{{siteName}}')
      AND t.body = replace(m.body, '{{site_name}}', '{{siteName}}'));

INSERT INTO notification_templates
  (id, event_id, channel_id, locale, version, subject, body, variables, updated_by, updated_at)
SELECT 'tpl_account_password_reset_email_import', 'account.password_reset', 'email', 'zh-CN',
  (SELECT coalesce(max(t.version), 0) + 1 FROM notification_templates t
    WHERE t.event_id = 'account.password_reset' AND t.channel_id = 'email' AND t.locale = 'zh-CN'),
  replace(m.subject, '{{site_name}}', '{{siteName}}'),
  replace(m.body, '{{site_name}}', '{{siteName}}'),
  '["time","username","code","siteName"]', 'legacy-mail-template-migration', '2026-12-07T00:00:00.000Z'
FROM mail_templates m
WHERE m.key = 'verification'
  AND NOT EXISTS (SELECT 1 FROM notification_templates t
    WHERE t.event_id = 'account.password_reset' AND t.channel_id = 'email' AND t.locale = 'zh-CN'
      AND t.subject = replace(m.subject, '{{site_name}}', '{{siteName}}')
      AND t.body = replace(m.body, '{{site_name}}', '{{siteName}}'));

INSERT INTO notification_templates
  (id, event_id, channel_id, locale, version, subject, body, variables, updated_by, updated_at)
SELECT 'tpl_subscription_expiring_email_import', 'subscription.expiring', 'email', 'zh-CN',
  (SELECT coalesce(max(t.version), 0) + 1 FROM notification_templates t
    WHERE t.event_id = 'subscription.expiring' AND t.channel_id = 'email' AND t.locale = 'zh-CN'),
  replace(replace(m.subject, '{{site_name}}', '{{siteName}}'), '{{expires_at}}', '{{expiresAt}}'),
  replace(replace(m.body, '{{site_name}}', '{{siteName}}'), '{{expires_at}}', '{{expiresAt}}'),
  '["time","username","plan","expiresAt","siteName"]', 'legacy-mail-template-migration', '2026-12-07T00:00:00.000Z'
FROM mail_templates m
WHERE m.key = 'expiry_reminder'
  AND NOT EXISTS (SELECT 1 FROM notification_templates t
    WHERE t.event_id = 'subscription.expiring' AND t.channel_id = 'email' AND t.locale = 'zh-CN'
      AND t.subject = replace(replace(m.subject, '{{site_name}}', '{{siteName}}'), '{{expires_at}}', '{{expiresAt}}')
      AND t.body = replace(replace(m.body, '{{site_name}}', '{{siteName}}'), '{{expires_at}}', '{{expiresAt}}'));

INSERT INTO notification_templates
  (id, event_id, channel_id, locale, version, subject, body, variables, updated_by, updated_at)
SELECT 'tpl_mail_broadcast_email_import', 'mail.broadcast', 'email', 'zh-CN',
  (SELECT coalesce(max(t.version), 0) + 1 FROM notification_templates t
    WHERE t.event_id = 'mail.broadcast' AND t.channel_id = 'email' AND t.locale = 'zh-CN'),
  m.subject, m.body,
  '["time","username","subject","body","siteName"]', 'legacy-mail-template-migration', '2026-12-07T00:00:00.000Z'
FROM mail_templates m
WHERE m.key = 'broadcast'
  AND NOT EXISTS (SELECT 1 FROM notification_templates t
    WHERE t.event_id = 'mail.broadcast' AND t.channel_id = 'email' AND t.locale = 'zh-CN'
      AND t.subject = m.subject AND t.body = m.body);
