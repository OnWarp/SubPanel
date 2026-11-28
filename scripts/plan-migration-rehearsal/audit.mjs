const issues = [
  ['unresolved_binding', `SELECT b.user_id,b.template_id FROM user_template_bindings b LEFT JOIN users u ON u.id=b.user_id
    LEFT JOIN entitlement_templates t ON t.id=b.template_id LEFT JOIN private_entitlement_templates o ON o.template_id=b.template_id
    WHERE u.id IS NULL OR t.id IS NULL OR (o.owner_user_id IS NOT NULL AND o.owner_user_id<>b.user_id)`],
  ['unresolved_plan_policy', 'SELECT template_id,plan_id FROM entitlement_plan_policies'],
  ['unresolved_group', `SELECT v.template_id,g.value AS group_id FROM entitlement_template_versions v
    JOIN json_each(v.config_json,'$.groupIds') g LEFT JOIN groups ON groups.id=g.value
    WHERE groups.id IS NULL AND v.version_no=(SELECT max(x.version_no) FROM entitlement_template_versions x WHERE x.template_id=v.template_id)`],
  ['unresolved_plan_group', 'SELECT p.plan_id,p.group_id FROM plan_groups p LEFT JOIN groups g ON g.id=p.group_id WHERE g.id IS NULL'],
  ['unresolved_direct_node', `SELECT v.template_id,n.value AS node_id FROM entitlement_template_versions v
    JOIN json_each(v.config_json,'$.nodeIds') n LEFT JOIN nodes ON nodes.id=n.value
    WHERE nodes.id IS NULL AND v.version_no=(SELECT max(x.version_no) FROM entitlement_template_versions x WHERE x.template_id=v.template_id)`],
  ['token_unverifiable', `SELECT a.user_id FROM user_subscription_access a LEFT JOIN users u ON u.id=a.user_id
    WHERE u.id IS NULL OR length(a.token_hash) IS NOT 43 OR a.token_hash GLOB '*[^A-Za-z0-9_-]*'
      OR nullif(a.encrypted_token,'') IS NULL`],
  ['archived_subscription_without_owner', `SELECT a.id FROM legacy_subscriptions_archive a
    LEFT JOIN users u ON u.id=a.user_id WHERE u.id IS NULL`],
  ['shared_archived_token', `SELECT a.id FROM legacy_subscriptions_archive a WHERE
    EXISTS (SELECT 1 FROM legacy_subscriptions_archive b WHERE b.id<>a.id AND b.token_hash=a.token_hash)
    OR EXISTS (SELECT 1 FROM user_subscription_access u WHERE u.token_hash=a.token_hash)`],
  ['shared_legacy_link', 'SELECT id FROM shares'],
  ['shared_binding_link', 'SELECT id FROM user_subscription_shares'],
  ['existing_legacy_route', 'SELECT rowid,target_scope,target_id FROM legacy_subscription_routes'],
  ['aggregate_digest_collision', `SELECT a.user_id FROM user_subscription_access a JOIN subscription_tokens t
    ON t.token_digest=a.token_hash WHERE t.id<>'migration:access:' || a.user_id`],
  ['unexpected_package_link', "SELECT id,user_id,user_plan_id FROM subscription_tokens WHERE scope='package'"],
  ['unresolved_legacy_receipt', `SELECT r.id FROM redemption_records r
    LEFT JOIN users u ON u.id=r.user_id LEFT JOIN redemption_codes c ON c.id=r.code_id
    WHERE u.id IS NULL OR c.id IS NULL`],
  ['unresolved_binding_receipt', `SELECT r.id FROM binding_redemption_records r
    LEFT JOIN user_template_bindings b ON b.user_id=r.user_id AND b.template_id=r.template_id
    LEFT JOIN redemption_codes c ON c.id=r.code_id WHERE b.user_id IS NULL OR c.id IS NULL`],
  ['overlapping_receipt_request', `SELECT r.id,b.id AS binding_receipt_id FROM redemption_records r
    JOIN binding_redemption_records b ON r.user_id=b.user_id AND r.idempotency_key=b.idempotency_key`],
  ['unresolved_code_batch', `SELECT c.id FROM redemption_codes c LEFT JOIN redemption_batches b ON b.id=c.batch_id
    LEFT JOIN entitlement_template_versions v ON v.id=b.template_version_id
    LEFT JOIN entitlement_templates t ON t.id=coalesce(b.template_id,v.template_id)
    WHERE t.id IS NULL OR v.id IS NULL OR (b.duration_json IS NOT NULL AND NOT json_valid(b.duration_json)) OR coalesce(b.duration_json,json_extract(v.config_json,'$.duration')) IS NULL
      OR json_type(coalesce(b.duration_json,json_extract(v.config_json,'$.duration')),'$.value') IS NOT 'integer'
      OR json_extract(coalesce(b.duration_json,json_extract(v.config_json,'$.duration')),'$.value')<=0
      OR coalesce(json_extract(coalesce(b.duration_json,json_extract(v.config_json,'$.duration')),'$.unit'),'')
        NOT IN ('day','week','month','year')`],
  ['foreign_key_violation', 'PRAGMA foreign_key_check'],
]

export function preflight(db, bindingConfig) {
  const manual = []
  // Live legacy rows require a separate, explicitly scoped compatibility design.
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='subscriptions'").get()) {
    for (const { id } of db.prepare('SELECT id FROM subscriptions').all()) {
      manual.push({ kind: 'live_legacy_subscription', id, disposition: 'retain_restricted_compatibility' })
    }
  }
  for (const version of db.prepare(`SELECT t.id,t.status AS template_status,v.schema_version,v.config_json
    FROM entitlement_templates t LEFT JOIN entitlement_template_versions v ON v.template_id=t.id
      AND v.version_no=(SELECT max(x.version_no) FROM entitlement_template_versions x WHERE x.template_id=t.id)`).all()) {
    try {
      const { quotaBytes, limits } = bindingConfig(version)
      if (quotaBytes !== null || limits.speedLimitMbps !== 0) manual.push({ kind: 'unresolved_template_limits', id: version.id })
    } catch {
      manual.push({ kind: 'unsupported_template_version', id: version.id })
    }
  }
  // Malformed JSON is already listed by template validation. Guard these reads so
  // the remaining source rows can still be audited.
  for (const [kind, sql] of issues) {
    const safeSql = sql.replaceAll('json_each(v.config_json,', "json_each(CASE WHEN json_valid(v.config_json) THEN v.config_json ELSE '{}' END,")
      .replaceAll("json_extract(v.config_json,'$.duration')", "CASE WHEN json_valid(v.config_json) THEN json_extract(v.config_json,'$.duration') END")
      .replaceAll('b.duration_json,', "CASE WHEN json_valid(b.duration_json) THEN b.duration_json END,")
    for (const row of db.prepare(safeSql).all()) {
      manual.push({ kind, ...row, disposition: kind.startsWith('shared_') ? 'retain_restricted_compatibility' : 'review_before_cutover' })
    }
  }
  return manual
}

const ids = ({ nodes }) => nodes.map(node => node.id).sort()

export async function compareResolvers(db, d1, worker, now) {
  const catalog = await worker.readCatalogFromD1(d1)
  const resolver = new worker.EntitlementResolver(d1)
  const differences = []
  const users = []
  const links = []
  const bindings = []
  const manual = []
  for (const user of db.prepare('SELECT id,enabled,deleted_at FROM users ORDER BY id').all()) {
    const old = await worker.resolveUserSubscription(d1, user.id, now, catalog)
    const userAvailable = worker.planUserEnabled(user)
    const newNodes = userAvailable ? ids(await resolver.resolve(user, null, now)) : []
    const oldNodes = ids(old)
    const entry = { userId: user.id, oldNodes, newNodes }
    users.push(entry)
    if (JSON.stringify(oldNodes) !== JSON.stringify(newNodes)) differences.push({ kind: 'user_nodes', ...entry })
    for (const diagnostic of old.diagnostics) manual.push({ kind: diagnostic, userId: user.id })

    if (old.access?.token_hash) {
      const token = await worker.readPlanToken(d1, old.access.token_hash)
      const oldAllowed = userAvailable && old.access.enabled === 1
      const newAllowed = userAvailable && token?.revoked_at === null
        && token.scope === 'aggregate' && token.user_id === user.id && token.user_plan_id === null
      const link = { userId: user.id, scope: 'aggregate', digestPresent: Boolean(token?.token_digest),
        ciphertextPresent: Boolean(token?.token_ciphertext), oldStatus: oldAllowed ? 'allowed' : 'denied',
        newStatus: newAllowed ? 'allowed' : 'denied', oldNodes: oldAllowed ? oldNodes : [], newNodes: newAllowed ? newNodes : [] }
      links.push(link)
      if (oldAllowed !== newAllowed || JSON.stringify(link.oldNodes) !== JSON.stringify(link.newNodes)) {
        differences.push({ kind: 'aggregate_link_scope', ...link })
      }
    }
    for (const b of db.prepare(`SELECT b.*,t.status AS template_status,o.owner_user_id FROM user_template_bindings b
      JOIN entitlement_templates t ON t.id=b.template_id LEFT JOIN private_entitlement_templates o ON o.template_id=t.id
      WHERE b.user_id=? ORDER BY b.template_id`).all(user.id)) {
      const instance = db.prepare(`SELECT i.*, p.enabled AS plan_enabled,p.owner_user_id FROM user_plans i
        JOIN plan_definitions p ON p.id=i.plan_id WHERE i.id='migration:binding:' || json_array(?,?)`).get(user.id, b.template_id)
      const oldStatus = b.status === 'revoked' ? 'revoked' : b.template_status !== 'enabled' ? 'plan_disabled'
        : b.expires_at !== null && b.expires_at <= now ? 'expired' : b.status === 'paused' ? 'paused'
          : b.starts_at > now ? 'pending' : 'active'
      const newStatus = instance ? worker.instanceDisplayStatus(instance, now) : 'missing'
      const scoped = await worker.resolveUserSubscription(d1, user.id, now, catalog, b.template_id)
      const previous = ids(scoped)
      const current = userAvailable && instance && (instance.owner_user_id === null || instance.owner_user_id === user.id)
        ? ids(await resolver.resolve(user, instance.id, now)) : []
      const scope = { userId: user.id, templateId: b.template_id, oldStatus, newStatus,
        oldNodes: previous, newNodes: current, startsAt: [b.starts_at, instance?.starts_at ?? null],
        expiresAt: [b.expires_at, instance?.expires_at ?? null] }
      bindings.push(scope)
      if (oldStatus !== newStatus || JSON.stringify(previous) !== JSON.stringify(current)) differences.push({ kind: 'binding_scope', ...scope })
    }
  }
  for (const row of db.prepare('SELECT id,token_hash FROM legacy_subscriptions_archive ORDER BY id').all()) {
    // The source snapshot has no live subscriptions. The pre-plan route had no
    // live row to serve. A new alias must not silently reactivate its archive.
    const alias = row.token_hash ? await worker.readAliasTarget(d1, row.token_hash) : null
    const link = { id: row.id, scope: 'archive', oldStatus: 'denied', newStatus: alias ? 'alias_present' : 'denied',
      oldNodes: [], newNodes: [] }
    links.push(link)
    if (alias) differences.push({ kind: 'archived_link_reactivated', ...link })
  }
  return { users, links, bindings, differences, manual }
}
