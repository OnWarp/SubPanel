-- Down migration for 0062_notification_center_p2.sql.
-- Removes the P2 tables, seeds and archived/imported rows. The legacy tables
-- (user_mail_preferences, user_mail_outbox, mail_templates) were never
-- modified, so rolling back restores the pre-P2 pipeline untouched. Rows
-- written to notification_preferences after the migration are additive user
-- choices and are left in place (the legacy pipeline reads the same table
-- after the P2 code rollback only down to P1 code, which ignores it).

DELETE FROM notification_delivery_attempts
  WHERE delivery_id IN (SELECT id FROM notification_deliveries WHERE id LIKE 'legacy-mail-dlv-%');
DELETE FROM notification_deliveries WHERE id LIKE 'legacy-mail-dlv-%';
DELETE FROM notification_read_states
  WHERE notification_id IN (SELECT id FROM notifications WHERE id LIKE 'legacy-mail-ntf-%');
DELETE FROM notifications WHERE id LIKE 'legacy-mail-ntf-%';
DELETE FROM notification_events WHERE id LIKE 'legacy-mail-evt-%';

DELETE FROM notification_templates WHERE updated_by = 'legacy-mail-template-migration';
DELETE FROM notification_templates
  WHERE id IN ('tpl_subscription_expiring_main_zh_v1', 'tpl_subscription_expiring_email_zh_v1',
               'tpl_mail_broadcast_main_zh_v1', 'tpl_mail_broadcast_email_zh_v1');
DELETE FROM notification_policies
  WHERE event_id IN ('subscription.expiring', 'mail.broadcast');

DROP TABLE IF EXISTS notification_user_locales;
DROP TABLE IF EXISTS notification_shadow_decisions;
DROP TABLE IF EXISTS notification_producer_modes;
