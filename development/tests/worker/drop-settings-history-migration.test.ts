import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import createSql from '../../../migrations/0060_user_settings_snapshots.sql?raw'
import dropSql from '../../../migrations/0080_drop_user_settings_snapshots.sql?raw'
import { splitSqlStatements } from './d1'

it('0080 removes the settings history table and index and can run twice', async () => {
  const run = (sql: string) => env.DB.batch(splitSqlStatements(sql).map(query => env.DB.prepare(query)))
  const objects = () => env.DB.prepare(
    "SELECT COUNT(*) FROM sqlite_master WHERE name IN ('user_settings_snapshots', 'user_settings_snapshots_revision')",
  ).first<number>('COUNT(*)')
  await run(createSql)
  expect(await objects()).toBe(2)
  await run(dropSql)
  expect(await objects()).toBe(0)
  await run(dropSql)
  expect(await objects()).toBe(0)
})
