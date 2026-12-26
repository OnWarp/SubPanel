-- Default features are always on (Roye 2026-12-27): in-app notifications
-- have no switch, and user-end default features (subscription/node pages
-- and links, subscription summary, redeem/download/notification entries,
-- view switching) have no switch either. Migrate stored off values to on;
-- external channel preferences are untouched.
UPDATE notification_channels SET enabled = 1, updated_at = '2026-12-27T00:00:00.000Z'
  WHERE id = 'inapp' AND enabled = 0;
UPDATE notification_policies SET priority = 'required', mode = 'required',
  updated_at = '2026-12-27T00:00:00.000Z'
  WHERE channel_id = 'inapp' AND priority <> 'required';
UPDATE notification_preferences SET mode = 'opt_in',
  updated_at = '2026-12-27T00:00:00.000Z'
  WHERE channel_id = 'inapp' AND mode = 'opt_out';
DELETE FROM system_settings
  WHERE key IN (
    'user_settings.subscriptions.page_enabled',
    'user_settings.subscriptions.show_aggregate',
    'user_settings.subscriptions.show_per_plan',
    'user_settings.nodes.page_enabled',
    'user_settings.nodes.allow_view_switch',
    'user_settings.mine.show_subscription_summary',
    'user_settings.mine.show_redeem_entry',
    'user_settings.mine.show_app_download_entry',
    'user_settings.mine.show_notification_prefs_entry',
    'user_settings.redeem_allowed',
    'show_app_downloads'
  ) AND value = 'false';
