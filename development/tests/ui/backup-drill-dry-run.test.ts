import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const script = 'development/scripts/backup-drill-dry-run'
const fixture = 'development/tests/fixtures/backup-drill/sample-backup.sql'
const names = ['0001_init.sql', '0083_provider_delivery.sql']

function run(status: number, ...args: string[]) {
  const child = spawnSync(script, ['--json', ...args], { encoding: 'utf8' })
  expect(child.status, child.stderr).toBe(status)
  const report = JSON.parse(child.stdout)
  expect(report.result).toBe(status ? 'FAIL' : 'PASS')
  return report.files
}

test('reads D1 statements and compares both 0079 entries independently', () => {
  const [file] = run(1, fixture)
  expect(file.tables).toHaveLength(14)
  expect(file.tables).toContain('provider_usage_snapshots')
  expect(file).toMatchObject({
    checksum: 'match',
    missing_key_tables: [],
    warnings: [],
    migrations: names,
    insert_rows_estimate: { users: 3, nodes: 2, sources: 1, audit_logs: 0, d1_migrations: 2 },
    errors: ['missing_migrations'],
  })
  expect(file.missing_migrations).toEqual(expect.arrayContaining([
    '0079_default_features_always_on.sql', '0079_drop_shares.sql',
  ]))
})

test('checks sidecars and continues after invalid files', ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), 'backup-drill-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  for (const name of names) writeFileSync(join(dir, name), '')
  const args = ['--migrations-dir', dir]
  expect(run(0, ...args, fixture)[0].missing_migrations).toEqual([])
  const bad = join(dir, 'bad.sql')
  copyFileSync(fixture, bad)
  expect(run(1, ...args, bad)[0].checksum).toBe('missing')
  writeFileSync(bad + '.sha256', '0'.repeat(64))
  expect(run(1, ...args, bad)[0].checksum).toBe('mismatch')
  writeFileSync(bad, new Uint8Array([255]))
  const batch = run(1, ...args, '--directory', dir, fixture)
  expect(batch).toHaveLength(4)
  expect(batch[0].result).toBe('PASS')
  expect(batch[1].errors).toContain('empty file')
  expect(batch[3].result).toBe('FAIL')
})
