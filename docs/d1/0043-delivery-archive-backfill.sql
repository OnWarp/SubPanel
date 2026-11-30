-- Historical PR6 rehearsal only. Confirm legacy_subscriptions_archive exists
-- in sqlite_master before including this SQL at the archive-copy marker in 0043.
-- Run the combined statements in one batch before the Delivery FK swaps.
INSERT INTO delivery_subscriptions (id, user_id, name, token_hash, token_prefix, encrypted_token, enabled, default_client, revision, starts_at, expires_at, created_at, updated_at, plan_id,
  traffic_gb,
  speed_limit_mbps,
  device_limit,
  plan_source,
  plan_note,
  plan_revoked,
  last_reminded_at)
SELECT id, user_id, name, token_hash, token_prefix, encrypted_token, enabled, default_client, revision, starts_at, expires_at, created_at, updated_at, plan_id,
  traffic_gb,
  speed_limit_mbps,
  device_limit,
  plan_source,
  plan_note,
  plan_revoked,
  last_reminded_at FROM legacy_subscriptions_archive
WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE key='delivery_metadata_backfilled');
-- Seed mutable Delivery data only once. A replay after a snapshot write must
-- not restore deleted assignments or override a reused subscription ID.
INSERT INTO delivery_group_order (subscription_id, group_id, position)
SELECT g.subscription_id, g.group_id, g.position FROM subscription_groups g
JOIN legacy_subscriptions_archive a ON a.id=g.subscription_id
WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE key='delivery_metadata_backfilled')
ON CONFLICT DO NOTHING;

-- Use issue-time provenance first, then the mapped template. Preserve an
-- explicit origin for historical imports that never had a mapping.
INSERT INTO delivery_template_provenance (subscription_id, version_id, version_no, template_name, redeemed)
SELECT s.id, v.id, v.version_no, coalesce(b.template_name, t.name), r.id IS NOT NULL
FROM legacy_subscriptions_archive s
LEFT JOIN unified_subscription_mappings m ON m.legacy_subscription_id=s.id
LEFT JOIN entitlement_template_versions mapped ON mapped.template_id=m.template_id
  AND mapped.version_no=(SELECT max(version_no) FROM entitlement_template_versions WHERE template_id=m.template_id)
LEFT JOIN subscription_template_origins o ON o.subscription_id=s.id
LEFT JOIN redemption_records r ON r.subscription_id=s.id
LEFT JOIN redemption_codes c ON c.id=r.code_id
LEFT JOIN redemption_batches b ON b.id=c.batch_id
JOIN entitlement_template_versions v ON v.id=coalesce(b.template_version_id, mapped.id, o.version_id)
JOIN entitlement_templates t ON t.id=v.template_id
WHERE NOT EXISTS (SELECT 1 FROM system_settings WHERE key='delivery_metadata_backfilled')
ON CONFLICT (subscription_id) DO NOTHING;

INSERT INTO system_settings (key, value, updated_at)
VALUES ('delivery_metadata_backfilled', 'true', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT (key) DO NOTHING;

