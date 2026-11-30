import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { run as rehearse } from './run.mjs'

const root = new URL('../../', import.meta.url)
const numberedMigrations = readdirSync(new URL('migrations/', root))
  .filter(name => /^\d{4}_.*\.sql$/.test(name)).sort()
const read = file => readFileSync(new URL(file, root), 'utf8')
const fixture = [
  ...readdirSync(new URL('migrations/', root)).filter(name => /^00[0-2]\d_.*\.sql$|^0030_.*\.sql$/.test(name))
    .sort().map(name => read(`migrations/${name}`)),
  `INSERT INTO system_settings (key,value,updated_at) VALUES
    ('unified_subscription_ready','true','2026-01-01'),('unified_subscription_public_ready','true','2026-01-01');`,
  read('docs/unified-subscription-pr6-full-NOT-EXECUTED.sql'),
  read('development/tests/fixtures/plans/production-shape.sql'),
  `INSERT INTO system_settings (key,value,updated_at) VALUES
    ('catalog_revision','1','2026-01-01'),('catalog_updated_at','"2026-01-01T00:00:00Z"','2026-01-01'),
    ('next_source_id','1','2026-01-01'),('next_node_id','2','2026-01-01'),('next_group_id','9','2026-01-01'),
    ('catalog_entity_order','{"sources":[],"nodes":["node_1"],"groups":["grp_1","grp_2","grp_3","grp_4","grp_5","grp_6","grp_7","grp_8"]}','2026-01-01');`,
].join('\n')
const imported = fixture + ['0031_plan_schema', '0032_group_metadata', '0033_plan_backfill']
  .map(name => read(`migrations/${name}.sql`)).join('\n')

function setup(t, sql = imported) {
  const dir = mkdtempSync(join(tmpdir(), 'plan-rehearsal-test-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const dump = join(dir, 'fixture.sql')
  const state = join(dir, 'state.sqlite')
  writeFileSync(dump, sql, { mode: 0o600 })
  async function run(args, expectedStatus = 0) {
    let stdout = ''
    let stderr = ''
    const status = await rehearse(['--export', dump, '--as-of', '2026-11-28T21:25:00Z', ...args], {
      log(value) { stdout += value },
      error(value) { stderr += value },
    })
    assert.equal(status, expectedStatus, stderr || stdout)
    assert.equal(stdout.includes('A'.repeat(43)), false)
    assert.equal(stdout.includes('AES-GCM'), false)
    assert.equal(stderr.includes('must not leak'), false)
    return JSON.parse(stdout || stderr)
  }
  return { dump, dir, state, run }
}

test('the numbered migrations build an empty database through 0044', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const metadata = numberedMigrations.find(name => name.startsWith('0043_'))
    assert.equal(numberedMigrations.at(-1), '0044_activity_events.sql')
    for (const name of numberedMigrations) db.exec(read(`migrations/${name}`))
    db.exec(read(`migrations/${metadata}`))
    assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name='legacy_subscriptions_archive'").all(), [])
    assert.deepEqual(db.prepare("SELECT id FROM plan_definitions WHERE id GLOB 'migration:template:*'").all(), [])
    for (const table of [
      'delivery_subscriptions', 'delivery_group_order', 'delivery_template_provenance',
      'activity_events', 'activity_event_ips',
    ]) {
      assert.deepEqual(db.prepare(`SELECT * FROM ${table}`).all(), [])
    }
    assert.equal(db.prepare('SELECT sequence FROM activity_event_watermark').get().sequence, 0)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally {
    db.close()
  }
})

test('0033 skips legacy template plans without an archive even when templates exist', () => {
  const db = new DatabaseSync(':memory:')
  try {
    for (const name of numberedMigrations.filter(name => Number(name.slice(0, 4)) <= 32)) db.exec(read(`migrations/${name}`))
    db.exec(`
      INSERT INTO entitlement_templates (id,name,description,status,allow_redemption,revision,created_by,created_at,updated_at)
      VALUES ('old','Old template','','enabled',1,1,'fixture','2026-01-01','2026-01-01');
      INSERT INTO entitlement_template_versions (id,template_id,version_no,schema_version,config_json,created_by,created_at)
      VALUES ('old-v1','old',1,1,'{"duration":{"unit":"day","value":30}}','fixture','2026-01-01');
    `)
    for (const name of numberedMigrations.filter(name => Number(name.slice(0, 4)) > 32)) db.exec(read(`migrations/${name}`))
    assert.deepEqual(db.prepare("SELECT id FROM plan_definitions WHERE id GLOB 'migration:template:*'").all(), [])
    assert.equal(db.prepare("SELECT template_id FROM plan_template_history WHERE id='old-v1'").get().template_id, 'old')
  } finally {
    db.close()
  }
})

test('the PR6 archive copy retains Delivery and migrated redemption codes on replay', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(imported)
    const archiveCopy = read('docs/d1/0043-delivery-archive-backfill.sql')
    const archiveMarker = '-- Historical PR6 archive copy goes here (docs/d1/0043-delivery-archive-backfill.sql).'
    for (const name of numberedMigrations.filter(name => Number(name.slice(0, 4)) > 33)) {
      const sql = read(`migrations/${name}`)
      db.exec(sql.replace(archiveMarker, archiveCopy))
    }
    const readDelivery = () => db.prepare('SELECT id FROM delivery_subscriptions ORDER BY id').all()
    const delivery = readDelivery()
    assert.equal(delivery.length, 4)
    assert.equal(db.prepare("SELECT count(*) AS count FROM plan_definitions WHERE id GLOB 'migration:template:*'").get().count, 6)
    assert.equal(db.prepare("SELECT plan_id FROM redeem_codes WHERE id='migration:code:code_1'").get().plan_id, 'migration:template:template_1')
    const sql = read('migrations/0043_backfill_legacy_template_metadata.sql').replace(archiveMarker, archiveCopy)
    db.exec(sql)
    assert.deepEqual(readDelivery(), delivery)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  } finally {
    db.close()
  }
})

test('dry-run compares real resolvers, link scopes and history after reset without opening a persistent database', async t => {
  const { dir, dump, run } = setup(t)
  const original = readFileSync(dump)
  const result = await run(['--dry-run', '--reset-migration'])
  assert.equal(result.stage, 'verified')
  assert.equal(result.removed, 21)
  assert.deepEqual(result.rounds.map(({ inserted, residual }) => [inserted, residual]), [[21, 0], [0, 0]])
  assert.deepEqual(result.users[1].oldNodes, ['node_1'])
  assert.deepEqual(result.users[1].newNodes, ['node_1'])
  assert.ok(result.links.some(link => link.scope === 'aggregate' && link.digestPresent && link.ciphertextPresent))
  assert.deepEqual(result.redemptionUsage.map(({ oldUsed, newUsed, oldReceipts, newReceipts }) =>
    [oldUsed, newUsed, oldReceipts, newReceipts]), [[1, 1, 1, 1]])
  assert.deepEqual(readFileSync(dump), original)
  assert.deepEqual(readdirSync(dir), ['fixture.sql'])
})

test('resumes after a completed backfill and refuses a changed source export', async t => {
  const { dump, state, run } = setup(t, fixture)
  const stopped = await run(['--state', state, '--stop-after-backfill'])
  assert.equal(stopped.stage, 'backfill')
  assert.equal(stopped.rounds[0].inserted, 21)
  const result = await run(['--state', state, '--resume'])
  assert.equal(result.resumedAfterBackfill, true)
  assert.equal(result.differenceCount, 0)
  assert.equal(result.rounds[1].inserted, 0)
  writeFileSync(dump, '\n', { flag: 'a' })
  assert.equal((await run(['--state', state, '--resume'], 1)).reason, 'checkpoint_mismatch')
})

test('a mid-backfill SQL failure rolls back and resume retries that stage', async t => {
  const { state, run } = setup(t, fixture + read('migrations/0031_plan_schema.sql') + `
    CREATE TRIGGER fixture_interrupt BEFORE INSERT ON redeem_codes BEGIN
      SELECT RAISE(ABORT,'must not leak');
    END;`)
  assert.equal((await run(['--state', state], 1)).stage, 'backfill')
  const db = new DatabaseSync(state)
  try {
    assert.equal(db.prepare('SELECT count(*) AS count FROM plan_definitions').get().count, 0)
    assert.equal(db.prepare('SELECT stage FROM phase7_rehearsal_checkpoint').get().stage, 'schema')
    db.exec('DROP TRIGGER fixture_interrupt')
  } finally {
    db.close()
  }
  const result = await run(['--state', state, '--resume'])
  assert.equal(result.resumedAfterBackfill, false)
  assert.equal(result.rounds[0].inserted, 21)
  assert.equal(result.differenceCount, 0)
})

test('ambiguous shared tokens and ownerless archives are listed and backfill is blocked', async t => {
  const { state, run } = setup(t, fixture + `
    UPDATE legacy_subscriptions_archive SET user_id=NULL,
      token_hash=(SELECT token_hash FROM user_subscription_access WHERE user_id='usr_2') WHERE id='sub_1';`)
  const result = await run(['--state', state], 1)
  assert.equal(result.stage, 'source_preflight')
  assert.deepEqual(result.manual, [
    { kind: 'archived_subscription_without_owner', id: 'sub_1', disposition: 'review_before_cutover' },
    { kind: 'shared_archived_token', id: 'sub_1', disposition: 'retain_restricted_compatibility' },
  ])
  assert.deepEqual(result.rounds, [])
  const db = new DatabaseSync(state, { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) AS count FROM subscription_tokens').get().count, 0)
  } finally {
    db.close()
  }
})

test('reports stale historical expiry and detects that an expired binding stays expired after reset', async t => {
  const now = Date.parse('2026-11-28T21:25:00Z')
  const { run } = setup(t, imported + `
    UPDATE user_template_bindings SET expires_at=${now}
    WHERE user_id='usr_2' AND template_id='template_3';`)
  const stale = await run(['--dry-run'], 1)
  assert.ok(stale.differences.some(difference => difference.kind === 'binding_fields'))
  const repairedCopy = await run(['--dry-run', '--reset-migration'])
  const binding = repairedCopy.bindings.find(row => row.templateId === 'template_3')
  assert.deepEqual(binding.expiresAt, [now, now])
  assert.equal(binding.oldStatus, 'expired')
  assert.equal(binding.newStatus, 'expired')
  assert.deepEqual(binding.newNodes, [])
})

test('fills a missing mapping in a frozen partial snapshot, then replays with zero writes', async t => {
  const { run } = setup(t, imported + `
    DELETE FROM plan_node_groups WHERE plan_id='migration:template:template_3' AND group_id='grp_3';`)
  const result = await run(['--dry-run'])
  assert.deepEqual(result.rounds.map(({ inserted, residual }) => [inserted, residual]), [[1, 0], [0, 0]])
  assert.deepEqual(result.counts.groups, { source: 7, target: 7 })
})
