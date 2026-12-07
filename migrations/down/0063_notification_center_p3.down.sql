-- Rollback for 0063_notification_center_p3.sql: drop the P3 tables, the
-- telegram channel row and its policy seeds. No other table is touched; the
-- telegram channel provider simply stops resolving once its row is gone.

DROP TABLE IF EXISTS notification_telegram_webhook_updates;
DROP TABLE IF EXISTS notification_telegram_bind_tokens;
DROP TABLE IF EXISTS notification_telegram_bindings;

DELETE FROM notification_policies WHERE channel_id = 'telegram';
DELETE FROM notification_channels WHERE id = 'telegram';
