-- Unified notification center P5 finish-up: admin-audience events default
-- to required (Roye 2026-12-08 01:30 approved "继续做").
--
-- `plan.created` / `user.registered` are admin-audience events
-- (worker/notifications/core/events.ts) and the user preference API refuses
-- them, so an `optional` seed means "never delivers by default". Set the six
-- seeded rows (inapp/email/telegram per event) to required. Only rows still
-- at the seeded `optional` priority are touched, so an administrator's
-- deliberate change (e.g. disabled) is kept. `mode` mirrors `priority` per
-- legacyModeMirror (required -> required). Re-applying is a no-op
-- (idempotent).

UPDATE notification_policies
SET priority = 'required', mode = 'required', updated_at = '2026-12-08T00:00:00.000Z'
WHERE event_id IN ('plan.created', 'user.registered') AND priority = 'optional';
