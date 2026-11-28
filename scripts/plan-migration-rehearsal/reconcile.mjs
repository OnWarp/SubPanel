const mappings = [
  ['templates', "SELECT id FROM entitlement_templates", "SELECT source_id AS id FROM plan_definitions WHERE source_type='template'"],
  ['legacyPlans', "SELECT id FROM plans", "SELECT source_id AS id FROM plan_definitions WHERE source_type='legacy_plan'"],
  ['bindings', "SELECT 'migration:binding:' || json_array(user_id,template_id) AS id FROM user_template_bindings", "SELECT id FROM user_plans WHERE source='migration'"],
  ['aggregateTokens', "SELECT 'migration:access:' || user_id AS id FROM user_subscription_access", "SELECT id FROM subscription_tokens WHERE id GLOB 'migration:access:*'"],
  ['codes', "SELECT 'migration:code:' || id AS id FROM redemption_codes", "SELECT id FROM redeem_codes WHERE id GLOB 'migration:code:*'"],
  ['receipts', `SELECT 'migration:legacy-receipt:' || id AS id FROM redemption_records UNION ALL
    SELECT 'migration:binding-receipt:' || id FROM binding_redemption_records`, "SELECT id FROM redemptions WHERE id GLOB 'migration:*-receipt:*'"],
  ['groups', `SELECT json_array(p.id,g.value) AS id FROM plan_definitions p
    JOIN entitlement_template_versions v ON v.template_id=p.source_id AND v.version_no=(
      SELECT max(x.version_no) FROM entitlement_template_versions x WHERE x.template_id=v.template_id)
    JOIN json_each(v.config_json,'$.groupIds') g WHERE p.source_type='template'
    UNION SELECT json_array(p.id,g.group_id) FROM plan_definitions p JOIN plan_groups g ON g.plan_id=p.source_id
      WHERE p.source_type='legacy_plan'`,
  "SELECT json_array(g.plan_id,g.group_id) AS id FROM plan_node_groups g JOIN plan_definitions p ON p.id=g.plan_id WHERE p.source_type IS NOT NULL"],
]

const fieldChecks = [
  ['binding_fields', `SELECT b.user_id,b.template_id FROM user_template_bindings b
    JOIN user_plans i ON i.id='migration:binding:' || json_array(b.user_id,b.template_id)
    LEFT JOIN plan_definitions p ON p.id=i.plan_id
    WHERE i.user_id IS NOT b.user_id OR p.source_type IS NOT 'template' OR p.source_id IS NOT b.template_id
      OR i.source IS NOT 'migration' OR i.source_id IS NOT json_array(b.user_id,b.template_id)
      OR i.starts_at IS NOT b.starts_at OR i.expires_at IS NOT b.expires_at OR i.status IS NOT b.status
      OR i.version IS NOT b.revision OR i.created_at IS NOT b.created_at OR i.updated_at IS NOT b.updated_at`],
  ['token_fields', `SELECT a.user_id FROM user_subscription_access a
    JOIN subscription_tokens t ON t.id='migration:access:' || a.user_id
    WHERE t.scope IS NOT 'aggregate' OR t.user_id IS NOT a.user_id OR t.user_plan_id IS NOT NULL
      OR t.token_digest IS NOT a.token_hash OR length(t.token_digest) IS NOT 43
      OR nullif(t.token_ciphertext,'') IS NULL OR t.token_ciphertext IS NOT a.encrypted_token
      OR t.revoked_at IS NOT (CASE WHEN a.enabled=0 THEN a.updated_at END)`],
  ['template_scope', `SELECT t.id FROM entitlement_templates t
    JOIN plan_definitions p ON p.source_type='template' AND p.source_id=t.id
    LEFT JOIN private_entitlement_templates o ON o.template_id=t.id
    LEFT JOIN entitlement_template_versions v ON v.template_id=t.id AND v.version_no=(
      SELECT max(x.version_no) FROM entitlement_template_versions x WHERE x.template_id=t.id)
    WHERE p.id IS NOT 'migration:template:' || t.id OR p.owner_user_id IS NOT o.owner_user_id
      OR p.enabled IS NOT (t.status='enabled')
      OR p.archived_at IS NOT (CASE WHEN t.status='archived' THEN t.updated_at END)
      OR p.duration_seconds IS NOT json_extract(v.config_json,'$.duration.value')
        * CASE json_extract(v.config_json,'$.duration.unit')
          WHEN 'day' THEN 86400 WHEN 'week' THEN 604800 WHEN 'month' THEN 2592000 WHEN 'year' THEN 31536000 END
      OR json_extract(p.remark,'$.template_version_id') IS NOT v.id
      OR json_extract(p.remark,'$.direct_node_ids') IS NOT json_extract(v.config_json,'$.nodeIds')`],
  ['legacy_plan_scope', `SELECT l.id FROM plans l JOIN plan_definitions p ON p.source_type='legacy_plan' AND p.source_id=l.id
    WHERE p.id IS NOT 'migration:legacy-plan:' || l.id OR p.enabled IS NOT l.enabled
      OR p.owner_user_id IS NOT NULL OR p.duration_seconds IS NOT l.duration_days*86400`],
  ['code_fields', `SELECT c.id FROM redemption_codes c JOIN redemption_batches b ON b.id=c.batch_id
    JOIN entitlement_template_versions v ON v.id=b.template_version_id
    JOIN redeem_codes n ON n.id='migration:code:' || c.id LEFT JOIN plan_definitions p ON p.id=n.plan_id
    WHERE n.max_uses IS NOT c.max_uses OR n.used_count IS NOT c.used_count OR n.per_user_limit IS NOT 1
      OR n.valid_until IS NOT b.redeem_deadline OR n.enabled IS NOT (b.enabled AND c.revoked=0)
      OR n.batch_id IS NOT b.id OR n.code_digest IS NOT c.code_digest OR n.digest_key_version IS NOT c.digest_key_version
      OR n.tail IS NOT c.tail OR n.remark IS NOT b.note OR n.duration_mode IS NOT 'fixed'
      OR n.duration_seconds IS NOT json_extract(coalesce(b.duration_json,json_extract(v.config_json,'$.duration')),'$.value')
        * CASE json_extract(coalesce(b.duration_json,json_extract(v.config_json,'$.duration')),'$.unit')
          WHEN 'day' THEN 86400 WHEN 'week' THEN 604800 WHEN 'month' THEN 2592000 WHEN 'year' THEN 31536000 END
      OR p.source_type IS NOT 'template' OR p.source_id IS NOT coalesce(b.template_id,v.template_id)`],
  ['legacy_receipt_fields', `SELECT r.id FROM redemption_records r JOIN redemptions n ON n.id='migration:legacy-receipt:' || r.id
    WHERE n.user_id IS NOT r.user_id OR n.code_id IS NOT 'migration:code:' || r.code_id
      OR n.redeemed_at IS NOT r.redeemed_at OR n.request_id IS NOT r.idempotency_key
      OR n.issued_subscription_id IS NOT r.issued_subscription_id OR n.user_plan_id IS NOT NULL`],
  ['binding_receipt_fields', `WITH receipts AS (
      SELECT r.*,row_number() OVER (PARTITION BY user_id,template_id ORDER BY redeemed_at DESC,id DESC) AS rank
      FROM binding_redemption_records r)
    SELECT r.id FROM receipts r JOIN redemptions n ON n.id='migration:binding-receipt:' || r.id
    WHERE n.user_id IS NOT r.user_id OR n.code_id IS NOT 'migration:code:' || r.code_id
      OR n.redeemed_at IS NOT r.redeemed_at OR n.request_id IS NOT r.idempotency_key
      OR n.issued_subscription_id IS NOT NULL OR n.user_plan_id IS NOT
        (CASE WHEN r.rank=1 THEN 'migration:binding:' || json_array(r.user_id,r.template_id) END)`],
]

export function reconcile(db) {
  const differences = []
  const counts = {}
  for (const [name, sourceSql, targetSql] of mappings) {
    const source = new Set(db.prepare(sourceSql).all().map(row => row.id))
    const target = new Set(db.prepare(targetSql).all().map(row => row.id))
    counts[name] = { source: source.size, target: target.size }
    for (const id of source) if (!target.has(id)) differences.push({ kind: 'missing_mapping', name, id })
    for (const id of target) if (!source.has(id)) differences.push({ kind: 'extra_mapping', name, id })
  }
  for (const [kind, sql] of fieldChecks) {
    for (const row of db.prepare(sql).all()) differences.push({ kind, ...row })
  }
  const inventory = db.prepare(`SELECT
    (SELECT count(*) FROM legacy_subscriptions_archive) AS archivedSubscriptions,
    (SELECT count(*) FROM subscription_groups) AS excludedLegacyGroupLinks,
    (SELECT count(*) FROM subscription_nodes) AS excludedLegacyNodeLinks,
    (SELECT count(*) FROM plan_definitions p JOIN json_each(p.remark,'$.direct_node_ids')) AS directNodeSelections,
    (SELECT count(*) FROM redemptions WHERE id GLOB 'migration:binding-receipt:*' AND user_plan_id IS NULL) AS historicalReceiptsWithoutInstance`).get()
  const redemptionUsage = db.prepare(`SELECT c.id, c.used_count AS oldUsed, n.used_count AS newUsed, c.max_uses AS oldMax,
    n.max_uses AS newMax, b.redeem_deadline AS oldDeadline, n.valid_until AS newDeadline,
    (SELECT count(*) FROM redemption_records r WHERE r.code_id=c.id)
      + (SELECT count(*) FROM binding_redemption_records r WHERE r.code_id=c.id) AS oldReceipts,
    (SELECT count(*) FROM redemptions r WHERE r.code_id=n.id) AS newReceipts
    FROM redemption_codes c JOIN redemption_batches b ON b.id=c.batch_id
    JOIN redeem_codes n ON n.id='migration:code:' || c.id ORDER BY c.id`).all()
  return { counts, differences, inventory, redemptionUsage }
}
