import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { applyDropSharesMigration, splitSqlStatements } from './d1'
import { setupContractedPlansAdmin } from './helpers'

const db = env.DB
const stamp = '2026-01-01T00:00:00.000Z'
const run = (sql: string) => db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))
const rows = async (sql: string) => (await db.prepare(sql).all()).results

beforeEach(async () => {
  await setupContractedPlansAdmin()
})

it('0079 drops the share tables, settings and permission and keeps subscriptions', async () => {
  await run(`
    INSERT INTO system_settings (key, value, updated_at) VALUES
      ('share_settings', '{"enabled":true}', '${stamp}'),
      ('shares_d1_ready', 'true', '${stamp}'),
      ('next_share_id', '3', '${stamp}'),
      ('registration_mode', '"closed"', '${stamp}')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;
    INSERT INTO permission_defaults (permission_key, effect, updated_at)
    VALUES ('share.create', 'allow', '${stamp}')
    ON CONFLICT(permission_key) DO NOTHING;
    INSERT INTO plan_definitions (id, name, created_at, updated_at)
    VALUES ('plan_1', 'Plan', '${stamp}', '${stamp}');
  `)
  const tablesBefore = (await rows(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  ) as Array<{ name: string }>).map(row => row.name)
  expect(tablesBefore).toContain('shares')
  expect(tablesBefore).toContain('user_subscription_shares')

  await applyDropSharesMigration()

  const tables = (await rows(
    "SELECT name FROM sqlite_master WHERE type = 'table'",
  ) as Array<{ name: string }>).map(row => row.name)
  expect(tables).not.toContain('shares')
  expect(tables).not.toContain('user_subscription_shares')
  expect(tables).toContain('subscription_tokens')
  expect(tables).toContain('plan_definitions')

  const triggers = (await rows(
    "SELECT name, sql FROM sqlite_master WHERE type = 'trigger'",
  ) as Array<{ name: string, sql: string }>)
  for (const trigger of [
    'p5_member_guard_shares_insert', 'p5_member_guard_shares_update',
    'p5_member_guard_user_subscription_shares_insert',
    'p5_member_guard_user_subscription_shares_update',
  ]) expect(triggers.map(row => row.name), trigger).not.toContain(trigger)
  const namespace = triggers.find(row => row.name === 'p5_membership_token_namespace')
  expect(namespace).toBeDefined()
  expect(namespace!.sql).not.toContain('shares')
  expect(namespace!.sql).toContain('subscription_tokens')

  expect(await rows(
    "SELECT key FROM system_settings WHERE key IN ('share_settings', 'shares_d1_ready', 'next_share_id')",
  )).toEqual([])
  expect(await rows("SELECT key FROM system_settings WHERE key = 'registration_mode'"))
    .toEqual([{ key: 'registration_mode' }])
  expect(await rows("SELECT permission_key FROM permission_defaults WHERE permission_key = 'share.create'"))
    .toEqual([])
  expect(await rows('SELECT count(*) AS value FROM plan_definitions')).toEqual([{ value: 1 }])
  expect(await rows('PRAGMA foreign_key_check')).toEqual([])
})
