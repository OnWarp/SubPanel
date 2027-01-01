import adminSessionDetailsSql from '../../../migrations/0087_admin_session_details.sql?raw'
import adminSessionsSql from "../../../migrations/0086_admin_sessions.sql?raw"
import syncSlotsSql from '../../../migrations/0085_catalog_sync_slots.sql?raw'
import compileJobCreationAuditSql from '../../../migrations/0058_compile_job_creation_audit.sql?raw'
import userMailSql from '../../../migrations/0059_user_mail.sql?raw'
import userSettingsSnapshotsSql from '../../../migrations/0060_user_settings_snapshots.sql?raw'
import dropSettingsHistorySql from '../../../migrations/0080_drop_user_settings_snapshots.sql?raw'
import notificationCenterSql from '../../../migrations/0061_notification_center.sql?raw'
import notificationCenterP2Sql from '../../../migrations/0062_notification_center_p2.sql?raw'
import notificationCenterP3Sql from '../../../migrations/0063_notification_center_p3.sql?raw'
import policyPrioritySql from '../../../migrations/0064_notification_policy_priority.sql?raw'
import notificationCenterP4Sql from '../../../migrations/0065_notification_center_p4.sql?raw'
import adminEventsRequiredSql from '../../../migrations/0066_notification_policy_admin_events_required.sql?raw'
import sourceEgressSql from '../../../migrations/0067_catalog_source_egress.sql?raw'
import sessionRevocationsSql from '../../../migrations/0068_session_revocations.sql?raw'
import consolidateDownloadsSql from '../../../migrations/0075_consolidate_downloads.sql?raw'
import catalogNodeLabelsSql from '../../../migrations/0076_catalog_node_labels.sql?raw'
import planNodesSql from '../../../migrations/0077_plan_nodes.sql?raw'
import dropNodeGroupsSql from '../../../migrations/0078_drop_node_groups.sql?raw'
import dropSharesSql from '../../../migrations/0079_drop_shares.sql?raw'
import readinessAlertStateSql from '../../../migrations/0073_readiness_alert_state.sql?raw'
import cronTaskStatusSql from '../../../migrations/0072_cron_task_status.sql?raw'
import retentionIndexesSql from '../../../migrations/0070_retention_indexes.sql?raw'
import sensitiveDeliveryPurgeSql from '../../../migrations/0069_sensitive_delivery_plaintext_purge.sql?raw'
import adminMailJobsSql from '../../../migrations/0057_admin_mail_jobs.sql?raw'
import adminTestDeliveriesSql from '../../../migrations/0056_admin_test_deliveries.sql?raw'
import deliveryArchiveBackfill from '../../../docs/d1/0043-delivery-archive-backfill.sql?raw'
import activitySql from '../../../migrations/0044_activity_events.sql?raw'
import templateMetadataSql from '../../../migrations/0043_backfill_legacy_template_metadata.sql?raw'
import membershipSql from '../../../migrations/0041_p5_subscription_memberships.sql?raw'
import assignmentSql from '../../../migrations/0040_p5_batch_assignments.sql?raw'
import trafficSql from '../../../migrations/0038_p5_traffic_grants.sql?raw'
import activationSql from '../../../migrations/0039_p5_first_activation.sql?raw'
import shareFkRetirementSql from '../../../migrations/0042_drop_legacy_share_fk.sql?raw'
import profileSql from '../../../migrations/0035_user_profiles.sql?raw'
import permissionSql from '../../../migrations/0036_feature_permissions.sql?raw'
import p5Sql from '../../../migrations/0037_p5_redemption_renewal.sql?raw'
import domainBindingsSql from '../../../migrations/0029_domain_bindings.sql?raw'
import siteDomainsP1Sql from '../../../migrations/0053_site_domains_p1.sql?raw'
import platformRendererSql from '../../../migrations/0034_subscription_platform_renderer.sql?raw'
import contractSql from '../../../docs/unified-subscription-pr6-full-NOT-EXECUTED.sql?raw'
import backfillSql from '../../../migrations/0028_unified_subscription_backfill.sql?raw'
import operationsSql from '../../../migrations/0027_unified_subscription_operations.sql?raw'
import unifiedSql from '../../../migrations/0026_unified_subscription.sql?raw'
import coreGSql from '../../../migrations/0025_core_g.sql?raw'
import subscriptionV2P3Sql from '../../../migrations/0023_subscription_v2_p3.sql?raw'
import compileJobsSql from '../../../migrations/0024_compile_jobs.sql?raw'
import subscriptionV2P2Sql from '../../../migrations/0022_subscription_v2_p2.sql?raw'
import subscriptionV2Sql from '../../../migrations/0021_subscription_v2_p1.sql?raw'
import conversionProfilesSql from '../../../migrations/0020_conversion_profiles.sql?raw'
import catalogSyncSql from '../../../migrations/0019_catalog_sync.sql?raw'
import subscriptionPlansSql from '../../../migrations/0018_subscription_plans.sql?raw'
import sourceKeepOnFailureSql from '../../../migrations/0016_source_keep_on_failure.sql?raw'
import templateEnhancementsSql from '../../../migrations/0017_template_enhancements.sql?raw'
import templatesSql from '../../../migrations/0015_subscription_templates.sql?raw'
import inviteRegistrationSql from '../../../migrations/0012_invite_registration.sql?raw'
import subscriptionPoolSql from '../../../migrations/0014_subscription_pool.sql?raw'
import stage3Sql from '../../../migrations/0010_stage3_admin.sql?raw'
import entitlementsSql from '../../../migrations/0008_entitlements.sql?raw'
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import initSql from '../../../migrations/0001_init.sql?raw'
import emailVerificationPurposeSql from '../../../migrations/0002_email_verification_purpose.sql?raw'
import sharesFkSql from '../../../migrations/0003_shares_subscription_fk.sql?raw'
import softDeleteSql from '../../../migrations/0004_user_soft_delete.sql?raw'
import registrationSql from '../../../migrations/0005_registration.sql?raw'
import appRefactorSql from '../../../migrations/0006_app_downloads_refactor.sql?raw'
import domainsSql from '../../../migrations/0007_domain_stage.sql?raw'
import ticketsNoticesSql from '../../../migrations/0009_tickets_notices.sql?raw'
import knowledgeBaseSql from '../../../migrations/0011_knowledge_base.sql?raw'

export const INIT_MIGRATION_NAME = '0001_init.sql'
export const SOFT_DELETE_MIGRATION_NAME = '0004_user_soft_delete.sql'

export const D1_TABLES = [
  'admin_login_history',
  'admin_mail_items',
  'admin_mail_jobs',
  'admin_sessions',
  'admin_test_deliveries',
  'allowed_email_domains',
  'app_platforms',
  'apps',
  'audit_logs',
  'binding_redemption_records',
  'catalog_sync_leases',
  'catalog_sync_runs',
  'compile_job_items',
  'compile_jobs',
  'conversion_bindings',
  'conversion_local_rule_sets',
  'conversion_profile_versions',
  'conversion_profiles',
  'conversion_rule_sources',
  'conversion_rule_version_snapshots',
  'cron_runs',
  'cron_task_status',
  'domain_bindings',
  'domain_verification_challenges',
  'domains',
  'email_change_requests',
  'email_verifications',
  'entitlement_plan_policies',
  'entitlement_template_versions',
  'entitlement_templates',
  'group_node_order',
  'group_nodes',
  'group_sources',
  'groups',
  'invitation_redemptions',
  'invitations',
  'invite_code_redemptions',
  'invite_codes',
  'kb_articles',
  'kb_categories',
  'mail_broadcasts',
  'mail_templates',
  'migration_runs',
  'node_raw_variants',
  'nodes',
  'notices',
  'notification_bindings',
  'notification_channels',
  'notification_deliveries',
  'notification_delivery_attempts',
  'notification_events',
  'notification_policies',
  'notification_preferences',
  'notification_producer_modes',
  'notification_read_states',
  'notification_shadow_decisions',
  'notification_telegram_bind_tokens',
  'notification_telegram_bindings',
  'notification_telegram_webhook_updates',
  'notification_templates',
  'notification_user_locales',
  'notifications',
  'panel_domains',
  'permission_defaults',
  'plan_groups',
  'plans',
  'private_entitlement_templates',
  'rate_limits',
  'readiness_alert_state',
  'redemption_batches',
  'redemption_codes',
  'redemption_records',
  'revoked_sessions',
  'shares',
  'sources',
  'subscription_creation',
  'subscription_domains',
  'subscription_groups',
  'subscription_nodes',
  'subscription_plan_migration',
  'subscription_platform_settings',
  'subscription_template_bindings',
  'subscription_template_default',
  'subscription_template_origins',
  'subscription_template_versions',
  'subscription_templates',
  'subscriptions',
  'system_settings',
  'ticket_replies',
  'tickets',
  'user_binding_requests',
  'user_entitlements_legacy',
  'user_mail_outbox',
  'user_mail_preferences',
  'user_permission_overrides',
  'user_permission_versions',
  'user_subscription_access',
  'user_subscription_reminders',
  'user_subscription_shares',
  'user_template_bindings',
  'username_history',
  'users',
] as const

export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = []
  let current = ''
  let inSingle = false
  let inDouble = false
  let inLineComment = false
  let inBlockComment = false

  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index]
    const next = sql[index + 1]
    if (inLineComment) {
      if (char === '\n') inLineComment = false
      continue
    }
    if (inBlockComment) {
      if (char === '*' && next === '/') {
        inBlockComment = false
        index += 1
      }
      continue
    }
    if (!inSingle && !inDouble && char === '-' && next === '-') {
      inLineComment = true
      index += 1
      continue
    }
    if (!inSingle && !inDouble && char === '/' && next === '*') {
      inBlockComment = true
      index += 1
      continue
    }
    if (char === "'" && !inDouble) {
      if (inSingle && next === "'") {
        current += "''"
        index += 1
        continue
      }
      inSingle = !inSingle
      current += char
      continue
    }
    if (char === '"' && !inSingle) {
      inDouble = !inDouble
      current += char
      continue
    }
    if (char === ';' && !inSingle && !inDouble) {
      const statement = current.trim()
      if (statement.length > 0) statements.push(statement)
      current = ''
      continue
    }
    current += char
  }

  const tail = current.trim()
  if (tail.length > 0) statements.push(tail)
  return statements
}

// Each migration file is applied under its own name, in production order,
// so tests exercise the same d1_migrations bookkeeping wrangler produces.
// baseInitMigration stays as an alias of initMigration so the batch-5
// upgrade-path tests can still build a pre-0002 database and then apply
// emailVerificationPurposeMigration on top of it.
export const initMigration = {
  name: INIT_MIGRATION_NAME,
  queries: splitSqlStatements(initSql),
}

export const baseInitMigration = initMigration

export const EMAIL_VERIFICATION_PURPOSE_MIGRATION_NAME = '0002_email_verification_purpose.sql'

export const emailVerificationPurposeMigration = {
  name: EMAIL_VERIFICATION_PURPOSE_MIGRATION_NAME,
  queries: splitSqlStatements(emailVerificationPurposeSql),
}

export const SHARES_FK_MIGRATION_NAME = '0003_shares_subscription_fk.sql'

export const sharesFkMigration = {
  name: SHARES_FK_MIGRATION_NAME,
  queries: splitSqlStatements(sharesFkSql),
}

export const softDeleteMigration = {
  name: SOFT_DELETE_MIGRATION_NAME,
  queries: splitSqlStatements(softDeleteSql),
}

export const REGISTRATION_MIGRATION_NAME = '0005_registration.sql'

export const registrationMigration = {
  name: REGISTRATION_MIGRATION_NAME,
  queries: splitSqlStatements(registrationSql),
}

export const APP_REFACTOR_MIGRATION_NAME = '0006_app_downloads_refactor.sql'

export const appRefactorMigration = {
  name: APP_REFACTOR_MIGRATION_NAME,
  queries: splitSqlStatements(appRefactorSql),
}

export const DOMAINS_MIGRATION_NAME = '0007_domain_stage.sql'

export const domainsMigration = {
  name: DOMAINS_MIGRATION_NAME,
  queries: splitSqlStatements(domainsSql),
}

export const domainBindingsMigration = {
  name: '0029_domain_bindings.sql',
  queries: splitSqlStatements(domainBindingsSql),
}

export const siteDomainsP1Migration = {
  name: '0053_site_domains_p1.sql',
  queries: splitSqlStatements(siteDomainsP1Sql),
}

export const platformRendererMigration = {
  name: '0034_subscription_platform_renderer.sql',
  queries: splitSqlStatements(platformRendererSql),
}

export const TICKETS_NOTICES_MIGRATION_NAME = '0009_tickets_notices.sql'

export const ticketsNoticesMigration = {
  name: TICKETS_NOTICES_MIGRATION_NAME,
  queries: splitSqlStatements(ticketsNoticesSql),
}

export const KNOWLEDGE_BASE_MIGRATION_NAME = '0011_knowledge_base.sql'

export const knowledgeBaseMigration = {
  name: KNOWLEDGE_BASE_MIGRATION_NAME,
  queries: splitSqlStatements(knowledgeBaseSql),
}

export const templatesMigration = {
  name: '0015_subscription_templates.sql',
  queries: splitSqlStatements(templatesSql),
}

export const templateEnhancementsMigration = {
  name: '0017_template_enhancements.sql',
  queries: splitSqlStatements(templateEnhancementsSql),
}

const triggerPattern = /CREATE TRIGGER [\s\S]*?\nEND;/gu
export async function installP5Schema(db: D1Database, { historical = false } = {}) {
  // Stage A plan-node tables ride along with the plan schema fixtures.
  const planColumns = await db.prepare('PRAGMA table_info(plan_definitions)').all<{ name: string }>()
  if (planColumns.results.length && !planColumns.results.some(column => column.name === 'outbound_rename')) {
    await db.batch(splitSqlStatements(planNodesSql).map(statement => db.prepare(statement)))
  }
  for (const sql of [p5Sql, trafficSql, activationSql, assignmentSql, membershipSql]) {
    const triggers = sql.match(triggerPattern) ?? []
    const statements = splitSqlStatements(sql.replace(triggerPattern, ''))
    await db.batch([...statements, ...triggers].map(statement => db.prepare(statement)))
  }
  // Contracted fixtures have no subscriptions table and no Delivery data.
  if (!historical) await db.batch(orderedMigrationQueries(p5RetirementSql).map(query => db.prepare(query)))
}

const [deliveryMetadataSql, planMetadataSql] = templateMetadataSql.split('-- Begin plan and P5 metadata backfill.')
const p5RetirementSql = planMetadataSql.split('-- Begin P5 schema retirement.')[1]

function withDeliveryArchiveBackfill(sql: string) {
  return sql.replace('-- Historical PR6 archive copy goes here (docs/d1/0043-delivery-archive-backfill.sql).', deliveryArchiveBackfill)
}

export function orderedMigrationQueries(sql: string) {
  const triggers = sql.match(triggerPattern) ?? []
  return splitSqlStatements(sql.replace(triggerPattern, () => 'MIGRATION_TRIGGER_PLACEHOLDER;'))
    .map(query => query === 'MIGRATION_TRIGGER_PLACEHOLDER' ? triggers.shift()! : query)
}

export async function installActivitySchema(db: D1Database = env.DB) {
  await applyD1Migrations(db, [{ name: '0044_activity_events.sql', queries: orderedMigrationQueries(activitySql) }])
}

export async function installDeliverySchema(db: D1Database = env.DB): Promise<void> {
  // Contracted fixtures have no `subscriptions` table (already archived) and no
  // Delivery tables, so readDelivery fails there. Unlike applyDeliveryMetadataFixture,
  // this skips the `subscriptions` rename and only creates the Delivery tables.
  await applyD1Migrations(db, [{ name: 'fixture-delivery-tables', queries: orderedMigrationQueries(withDeliveryArchiveBackfill(deliveryMetadataSql)) }])
}

export async function applyDeliveryMetadataFixture(db: D1Database = env.DB) {
  // Stage the PR6 parent name without contracting the template fixtures.
  await applyBackfillMigration(db)
  // These Delivery fixtures stop before the plan and P5 schema.
  await applyD1Migrations(db, [{
    name: 'fixture-delivery-metadata',
    queries: [
      'ALTER TABLE subscriptions RENAME TO legacy_subscriptions_archive',
      ...orderedMigrationQueries(withDeliveryArchiveBackfill(deliveryMetadataSql)),
    ],
  }])
}

export async function replayTemplateMetadataMigration(db: D1Database = env.DB) {
  const archive = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='legacy_subscriptions_archive'").first()
  const sql = archive ? withDeliveryArchiveBackfill(templateMetadataSql) : templateMetadataSql
  await db.batch(orderedMigrationQueries(sql).map(query => db.prepare(query)))
}

export function planFixtureReset(schemaDown: string) {
  const membershipTriggers = [...membershipSql.matchAll(/CREATE TRIGGER (\w+)/gu)]
    .map(([, name]) => `DROP TRIGGER IF EXISTS ${name};`).join('\n')
  return `${membershipTriggers}
DROP TABLE IF EXISTS p5_membership_requests;
DROP TABLE IF EXISTS p5_membership_tokens;
DROP TABLE IF EXISTS p5_subscription_memberships;
DROP TABLE IF EXISTS p5_assignment_items;
DROP TABLE IF EXISTS p5_assignment_jobs;
DROP TABLE IF EXISTS p5_instance_activations;
DROP TABLE IF EXISTS p5_traffic_revocations;
DROP TABLE IF EXISTS p5_traffic_grants;
DROP TABLE IF EXISTS plan_node_members;
DROP TABLE IF EXISTS plan_source_rules;
DROP TABLE IF EXISTS p5_redemption_effects;
${schemaDown.replace('DROP TABLE IF EXISTS plan_definitions;', `DROP TABLE IF EXISTS p5_redeem_batches;
DROP TABLE IF EXISTS p5_plan_snapshots;
DROP TABLE IF EXISTS plan_definitions;`)}`
}

export const conversionProfilesMigration = {
  name: '0020_conversion_profiles.sql',
  queries: [
    ...splitSqlStatements(conversionProfilesSql.replace(triggerPattern, '')),
    ...(conversionProfilesSql.match(triggerPattern) ?? []),
  ],
}

export const userProfilesMigration = {
  name: '0035_user_profiles.sql',
  queries: splitSqlStatements(profileSql),
}

export const featurePermissionsMigration = {
  name: '0036_feature_permissions.sql',
  queries: splitSqlStatements(permissionSql),
}

export async function applyMigrations(db: D1Database = env.DB): Promise<void> {
  await applyD1Migrations(db, [
    initMigration,
    emailVerificationPurposeMigration,
    sharesFkMigration,
    softDeleteMigration,
    registrationMigration,
    appRefactorMigration,
    domainsMigration,
    { name: '0008_entitlements.sql', queries: splitSqlStatements(entitlementsSql) },
    ticketsNoticesMigration,
    { name: '0010_stage3_admin.sql', queries: splitSqlStatements(stage3Sql) },
    knowledgeBaseMigration,
    { name: '0012_invite_registration.sql', queries: splitSqlStatements(inviteRegistrationSql) },
    { name: '0014_subscription_pool.sql', queries: splitSqlStatements(subscriptionPoolSql) },
    templatesMigration,
    { name: '0016_source_keep_on_failure.sql', queries: splitSqlStatements(sourceKeepOnFailureSql) },
    templateEnhancementsMigration,
    { name: '0018_subscription_plans.sql', queries: splitSqlStatements(subscriptionPlansSql) },
    { name: '0019_catalog_sync.sql', queries: splitSqlStatements(catalogSyncSql) },
    conversionProfilesMigration,
    { name: '0021_subscription_v2_p1.sql', queries: splitSqlStatements(subscriptionV2Sql) },
    { name: '0022_subscription_v2_p2.sql', queries: [
      ...splitSqlStatements(subscriptionV2P2Sql.replace(triggerPattern, '')),
      ...(subscriptionV2P2Sql.match(triggerPattern) ?? []),
    ] },
    { name: '0023_subscription_v2_p3.sql', queries: [
      ...splitSqlStatements(subscriptionV2P3Sql.replace(triggerPattern, '')),
      ...(subscriptionV2P3Sql.match(triggerPattern) ?? []),
    ] },
    { name: '0024_compile_jobs.sql', queries: [
      ...splitSqlStatements(compileJobsSql.replace(triggerPattern, '')),
      ...(compileJobsSql.match(triggerPattern) ?? []),
    ] },
    { name: '0025_core_g.sql', queries: coreGSql.trim().split(/;\s*\n(?=(?:ALTER|DROP|CREATE)|$)/u).filter(Boolean) },
  ])
  await applyUnifiedMigration(db)
  await applyD1Migrations(db, [domainBindingsMigration, siteDomainsP1Migration, platformRendererMigration, userProfilesMigration, featurePermissionsMigration,
    { name: '0056_admin_test_deliveries.sql', queries: splitSqlStatements(adminTestDeliveriesSql) },
    { name: '0057_admin_mail_jobs.sql', queries: splitSqlStatements(adminMailJobsSql) },
    { name: '0058_compile_job_creation_audit.sql', queries: [
      ...splitSqlStatements(compileJobCreationAuditSql.replace(triggerPattern, '')),
      ...(compileJobCreationAuditSql.match(triggerPattern) ?? []),
    ] },
    { name: '0059_user_mail.sql', queries: splitSqlStatements(userMailSql) },
    { name: '0060_user_settings_snapshots.sql', queries: splitSqlStatements(userSettingsSnapshotsSql) },
    { name: '0061_notification_center.sql', queries: splitSqlStatements(notificationCenterSql) },
    { name: '0062_notification_center_p2.sql', queries: splitSqlStatements(notificationCenterP2Sql) },
    { name: '0063_notification_center_p3.sql', queries: splitSqlStatements(notificationCenterP3Sql) },
    { name: '0064_notification_policy_priority.sql', queries: splitSqlStatements(policyPrioritySql) },
    { name: '0065_notification_center_p4.sql', queries: splitSqlStatements(notificationCenterP4Sql) },
    { name: '0066_notification_policy_admin_events_required.sql', queries: splitSqlStatements(adminEventsRequiredSql) },
    { name: '0067_catalog_source_egress.sql', queries: splitSqlStatements(sourceEgressSql) },
    { name: '0068_session_revocations.sql', queries: splitSqlStatements(sessionRevocationsSql) },
    { name: '0070_retention_indexes.sql', queries: splitSqlStatements(retentionIndexesSql) },
    { name: '0072_cron_task_status.sql', queries: splitSqlStatements(cronTaskStatusSql) },
    { name: '0073_readiness_alert_state.sql', queries: splitSqlStatements(readinessAlertStateSql) },
    { name: '0075_consolidate_downloads.sql', queries: splitSqlStatements(consolidateDownloadsSql) },
    { name: '0076_catalog_node_labels.sql', queries: splitSqlStatements(catalogNodeLabelsSql) },
    { name: '0080_drop_user_settings_snapshots.sql', queries: splitSqlStatements(dropSettingsHistorySql) },
    { name: '0085_catalog_sync_slots.sql', queries: splitSqlStatements(syncSlotsSql) },
    { name: '0086_admin_sessions.sql', queries: splitSqlStatements(adminSessionsSql) },
    { name: '0087_admin_session_details.sql', queries: splitSqlStatements(adminSessionDetailsSql) },
  ])
  // 0069 references mcp_sensitive_deliveries (created by 0052); fixtures that
  // have not applied 0052 yet must skip it, mirroring deployment order.
  if ((await listTables(db)).includes('mcp_sensitive_deliveries')) {
    await applyD1Migrations(db, [
      { name: '0069_sensitive_delivery_plaintext_purge.sql', queries: splitSqlStatements(sensitiveDeliveryPurgeSql) },
    ])
  }
}

export async function listTables(db: D1Database = env.DB): Promise<string[]> {
  const listed = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all<{ name: string }>()
  return listed.results.map((row) => row.name).filter((name) => !name.startsWith('_cf_'))
}

export async function emptyDatabase(db: D1Database = env.DB): Promise<void> {
  const names = await listTables(db)
  if (names.length === 0) return
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`
  const objects = await db.prepare(
    "SELECT type, name FROM sqlite_master WHERE type IN ('view', 'trigger')",
  ).all<{ type: 'view' | 'trigger'; name: string }>()
  const dependencies = new Map(await Promise.all(names.map(async (name) => {
    const foreignKeys = await db.prepare(`PRAGMA foreign_key_list(${quote(name)})`).all<{ table: string }>()
    return [name, foreignKeys.results.map((key) => key.table).filter((parent) => parent !== name)] as const
  })))
  const dropOrder: string[] = []
  while (dependencies.size) {
    const parents = new Set([...dependencies.values()].flat())
    const leaves = [...dependencies.keys()].filter((name) => !parents.has(name))
    if (!leaves.length) throw new Error('Test schema contains a foreign key cycle')
    for (const name of leaves) {
      dropOrder.push(name)
      dependencies.delete(name)
    }
  }
  await db.batch([
    ...objects.results.map(({ type, name }) => db.prepare(`DROP ${type} IF EXISTS ${quote(name)}`)),
    ...dropOrder.map((name) => db.prepare(`DROP TABLE IF EXISTS ${quote(name)}`)),
  ])
}

export async function applyUnifiedMigration(db: D1Database = env.DB) {
  await applyD1Migrations(db, [{
    name: '0026_unified_subscription.sql',
    queries: [
      ...splitSqlStatements(unifiedSql.replace(triggerPattern, '')),
      ...(unifiedSql.match(triggerPattern) ?? []),
    ],
  }, { name: '0027_unified_subscription_operations.sql', queries: splitSqlStatements(operationsSql) }])
}

export async function applyBackfillMigration(db: D1Database = env.DB) {
  await applyD1Migrations(db, [{ name: '0028_unified_subscription_backfill.sql', queries: [
    ...splitSqlStatements(backfillSql.replace(triggerPattern, '')),
    ...(backfillSql.match(triggerPattern) ?? []),
  ] }])
}

export async function applyShareFkRetirement(db: D1Database = env.DB) {
  await db.batch(orderedMigrationQueries(shareFkRetirementSql).map(query => db.prepare(query)))
}

export async function applyContraction(db: D1Database = env.DB) {
  await applyMigrations(db)
  await applyBackfillMigration(db)
  // This historical fixture applies PR6 before P5 exists.
  const preP5ShareSql = shareFkRetirementSql.split('-- Restore P5 share and token guards')[0]
  await applyD1Migrations(db, [{
    name: '0042_drop_legacy_share_fk.sql', queries: orderedMigrationQueries(preP5ShareSql),
  }])
  const flags = [
    'accounts_d1_ready', 'apps_d1_ready', 'catalog_d1_ready', 'delivery_d1_ready',
    'unified_subscription_ready', 'unified_subscription_public_ready',
  ]
  await db.batch(flags.map(flag => db.prepare(
    "INSERT OR REPLACE INTO system_settings (key,value,updated_at) VALUES (?,'true',?)",
  ).bind(flag, new Date().toISOString())))
  // Protect trigger-body semicolons while preserving statement order in the atomic batch.
  const triggers = contractSql.match(triggerPattern) ?? []
  const queries = splitSqlStatements(contractSql.replace(triggerPattern, () => 'PR6_TRIGGER_PLACEHOLDER;'))
    .map(query => query === 'PR6_TRIGGER_PLACEHOLDER' ? triggers.shift()! : query)
  await applyD1Migrations(db, [{ name: 'pr6-full-contraction', queries }])
}

export const dropNodeGroupsMigration = {
  name: '0078_drop_node_groups.sql',
  queries: orderedMigrationQueries(dropNodeGroupsSql),
}

export async function applyDropNodeGroupsMigration(db: D1Database = env.DB) {
  await applyD1Migrations(db, [dropNodeGroupsMigration])
}

export const dropSharesMigration = {
  name: '0079_drop_shares.sql',
  queries: orderedMigrationQueries(dropSharesSql),
}

export async function applyDropSharesMigration(db: D1Database = env.DB) {
  await applyD1Migrations(db, [dropSharesMigration])
}
