-- Down migration for 0066_notification_policy_admin_events_required.sql.
-- Restores the seeded optional/opt_out defaults for the two admin-audience
-- events. Only rows at `required` are reverted, so an administrator's
-- deliberate change after 0066 is kept.

UPDATE notification_policies
SET priority = 'optional', mode = 'opt_out', updated_at = '2026-12-08T00:00:00.000Z'
WHERE event_id IN ('plan.created', 'user.registered') AND priority = 'required';
