import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { applyDropNodeGroupsMigration, installDeliverySchema, splitSqlStatements } from './d1'
import { setupContractedPlansAdmin } from './helpers'

const db = env.DB
const stamp = '2026-01-01T00:00:00.000Z'
const run = (sql: string) => db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))
const rows = async (sql: string) => (await db.prepare(sql).all()).results

beforeEach(async () => {
  await setupContractedPlansAdmin()
  await installDeliverySchema()
  // The contracted fixture stops before 0032; production groups carry the
  // enabled flag 0078 filters on.
  const columns = await rows('PRAGMA table_info(groups)') as Array<{ name: string }>
  if (!columns.some(column => column.name === 'enabled')) {
    await run('ALTER TABLE groups ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))')
  }
})

it('0078 freezes static group membership, drops every group table and keeps members', async () => {
  await run(`
    INSERT INTO sources (id, name, type, enabled, warnings, created_at, updated_at)
    VALUES ('src_1', 'Source', 'manual', 1, '[]', '${stamp}', '${stamp}'),
      ('src_off', 'Disabled source', 'manual', 0, '[]', '${stamp}', '${stamp}');
    INSERT INTO nodes (id, protocol, display_name, server, port, credentials, extensions,
      fingerprint, source_ids, enabled, retained, sort_order, created_at, updated_at)
    VALUES
      ('node_a', 'shadowsocks', 'A', 'a.example.test', 8388, '{}', '{}', 'fp-a', '["src_1"]', 1, 0, 0, '${stamp}', '${stamp}'),
      ('node_b', 'shadowsocks', 'B', 'b.example.test', 8388, '{}', '{}', 'fp-b', '["src_1"]', 1, 0, 1, '${stamp}', '${stamp}'),
      ('node_c', 'shadowsocks', 'C', 'c.example.test', 8388, '{}', '{}', 'fp-c', '[]', 1, 0, 2, '${stamp}', '${stamp}'),
      ('node_d', 'shadowsocks', 'D', 'd.example.test', 8388, '{}', '{}', 'fp-d', '["src_1"]', 0, 0, 3, '${stamp}', '${stamp}'),
      ('node_e', 'shadowsocks', 'E', 'e.example.test', 8388, '{}', '{}', 'fp-e', '["src_1"]', 1, 0, 4, '${stamp}', '${stamp}'),
      ('node_f', 'shadowsocks', 'F', 'f.example.test', 8388, '{}', '{}', 'fp-f', '["src_off"]', 1, 0, 5, '${stamp}', '${stamp}');
    INSERT INTO groups (id, name, enabled, created_at, updated_at)
    VALUES ('grp_1', 'Main', 1, '${stamp}', '${stamp}'),
      ('grp_off', 'Disabled group', 0, '${stamp}', '${stamp}');
    INSERT INTO group_sources (group_id, source_id, position) VALUES ('grp_1', 'src_1', 0), ('grp_1', 'src_off', 1);
    INSERT INTO group_nodes (group_id, node_id, relation, position)
    VALUES ('grp_1', 'node_c', 'included', 0), ('grp_1', 'node_e', 'excluded', 0),
      ('grp_off', 'node_a', 'included', 0);
    INSERT INTO group_node_order (group_id, node_id, position) VALUES ('grp_1', 'node_a', 0);
    INSERT INTO plan_definitions (id, name, created_at, updated_at)
    VALUES ('plan_1', 'Plan', '${stamp}', '${stamp}');
    INSERT INTO plan_node_groups (plan_id, group_id) VALUES ('plan_1', 'grp_1');
    INSERT INTO plan_node_members (plan_id, node_id, relation, position, origin, created_at, updated_at)
    VALUES ('plan_1', 'node_a', 'included', 0, 'backfill', '${stamp}', '${stamp}');
    INSERT INTO plans (id, name, duration_days, created_at, updated_at)
    VALUES ('legacy_1', 'Legacy', 30, '${stamp}', '${stamp}');
    INSERT INTO plan_groups (plan_id, group_id, position) VALUES ('legacy_1', 'grp_1', 0);
    INSERT INTO legacy_subscriptions_archive (id, name, token_hash, token_prefix, encrypted_token,
      enabled, default_client, revision, created_at, updated_at)
    VALUES ('sub_1', 'Sub', '${'A'.repeat(43)}', 'fixture1', '{}', 1, 'generic', 1, '${stamp}', '${stamp}');
    INSERT INTO delivery_subscriptions (id, name, token_hash, token_prefix, encrypted_token,
      enabled, default_client, revision, created_at, updated_at)
    VALUES ('sub_1', 'Sub', '${'A'.repeat(43)}', 'fixture1', '{}', 1, 'generic', 1, '${stamp}', '${stamp}');
    INSERT INTO delivery_group_order (subscription_id, group_id, position)
    VALUES ('sub_1', 'grp_1', 0), ('sub_1', 'grp_off', 1);
    INSERT INTO subscription_groups (subscription_id, group_id, position) VALUES ('sub_1', 'grp_1', 0);
    INSERT INTO subscription_nodes (subscription_id, node_id, position) VALUES ('sub_1', 'node_c', 5);
    INSERT INTO p5_plan_snapshots (id, plan_id, definition_version, config_json, created_at)
    VALUES ('snap_1', 'plan_1', 1, '{"groupIds":["grp_1","grp_off"],"nodeIds":["node_b"],"duration":null}', 0),
      ('snap_2', 'plan_1', 1, '{"nodeIds":["node_a"]}', 0);
    INSERT INTO compile_jobs (id, actor_user_id, platform, plan_id, group_id, total, created_at, updated_at)
    VALUES ('job_1', 'usr_1', 'mihomo', 'plan_1', 'grp_1', 3, '${stamp}', '${stamp}');
    INSERT INTO system_settings (key, value, updated_at) VALUES ('next_group_id', '3', '${stamp}');
  `)

  await applyDropNodeGroupsMigration()

  // Static membership frozen: source-bound A/B plus included C; excluded E,
  // disabled node D, disabled-source F and the disabled group contribute
  // nothing. The pre-existing direct selection keeps its position.
  expect(await rows('SELECT node_id, position FROM subscription_nodes ORDER BY position')).toEqual([
    { node_id: 'node_c', position: 5 },
    { node_id: 'node_a', position: 10000 },
    { node_id: 'node_b', position: 10001 },
  ])

  const snapshots = await rows('SELECT id, config_json FROM p5_plan_snapshots ORDER BY id') as Array<{ id: string, config_json: string }>
  const snap1 = JSON.parse(snapshots[0].config_json)
  expect(snap1).not.toHaveProperty('groupIds')
  expect([...snap1.nodeIds].sort()).toEqual(['node_a', 'node_b', 'node_c'])
  expect(snap1.duration).toBeNull()
  expect(JSON.parse(snapshots[1].config_json)).toEqual({ nodeIds: ['node_a'] })
  // The immutability guard is recreated after the one rewrite.
  await expect(db.prepare("UPDATE p5_plan_snapshots SET config_json = '{}' WHERE id = 'snap_1'").run())
    .rejects.toThrow(/immutable/)

  const tables = (await rows(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  ) as Array<{ name: string }>).map(row => row.name)
  for (const table of [
    'delivery_group_order', 'plan_node_groups', 'group_node_order', 'group_nodes',
    'group_sources', 'subscription_groups', 'plan_groups', 'groups',
  ]) expect(tables, table).not.toContain(table)

  const triggers = (await rows(
    "SELECT name FROM sqlite_master WHERE type = 'trigger'",
  ) as Array<{ name: string }>).map(row => row.name)
  for (const trigger of ['entitlement_group_in_use', 'redemption_group_in_use', 'entitlement_version_groups_exist']) {
    expect(triggers, trigger).not.toContain(trigger)
  }
  expect(triggers).toContain('compile_job_created')
  expect(triggers).toContain('p5_plan_snapshots_no_update')

  const jobColumns = (await rows('PRAGMA table_info(compile_jobs)') as Array<{ name: string }>)
    .map(row => row.name)
  expect(jobColumns).not.toContain('group_id')
  await run(`INSERT INTO compile_jobs (id, actor_user_id, platform, plan_id, total, created_at, updated_at)
    VALUES ('job_2', 'usr_1', 'mihomo', 'plan_1', 3, '${stamp}', '${stamp}')`)
  const audit = await rows(
    "SELECT detail FROM audit_logs WHERE target_id = 'job_2' AND action = 'compile_job.created'",
  ) as Array<{ detail: string }>
  expect(audit).toHaveLength(1)
  expect(JSON.parse(audit[0].detail)).toEqual({ platform: 'mihomo', planId: 'plan_1', total: 3 })

  expect(await rows("SELECT key FROM system_settings WHERE key = 'next_group_id'")).toEqual([])
  // Members, nodes and plans are untouched.
  expect(await rows('SELECT plan_id, node_id, relation, origin FROM plan_node_members')).toEqual([
    { plan_id: 'plan_1', node_id: 'node_a', relation: 'included', origin: 'backfill' },
  ])
  expect(await rows('SELECT count(*) AS value FROM nodes')).toEqual([{ value: 6 }])
  expect(await rows('SELECT count(*) AS value FROM plan_definitions')).toEqual([{ value: 1 }])
  expect(await rows('PRAGMA foreign_key_check')).toEqual([])
})
