-- Unified notification center P4: producer switch for the legacy admin
-- Telegram chain and the dead-table cleanup.
--
-- 1. Seeds the producer modes for the two admin-audience events that the
--    legacy 0045 Telegram chain serves (plan.created, user.registered).
--    `shadow` keeps the legacy chain as the only real sender while the
--    unified policy decision is recorded for comparison (the same seeding
--    strategy 0062 applied to the migrated mail producers).
-- 2. Drops notification_digest_batches. The P0 inventory verified the table
--    has been dead since 0045 created it — no code reads or writes it (grep
--    over worker/, src/, shared/ finds only this migration and its rollback).

INSERT INTO notification_producer_modes (event_key, channel_id, mode, updated_at) VALUES
  ('plan.created', 'telegram', 'shadow', '2026-12-07T00:00:00.000Z'),
  ('user.registered', 'telegram', 'shadow', '2026-12-07T00:00:00.000Z')
ON CONFLICT DO NOTHING;

DROP TABLE IF EXISTS notification_digest_batches;
