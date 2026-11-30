import { createHash } from 'node:crypto'
import { closeSync, openSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { preflight, compareResolvers } from './audit.mjs'
import { reconcile } from './reconcile.mjs'
import { loadResolvers, readOnlyD1 } from './resolvers.mjs'

const migration = name => readFileSync(new URL(`../../migrations/${name}.sql`, import.meta.url), 'utf8')
const schema = migration('0031_plan_schema')
const metadata = migration('0032_group_metadata')
const backfill = migration('0033_plan_backfill')
// The current resolver joins these tables even for instances imported by 0033.
const resolverMigrations = [
  ['p5_plan_snapshots', migration('0037_p5_redemption_renewal')],
  ['p5_traffic_grants', migration('0038_p5_traffic_grants')],
  ['p5_instance_activations', migration('0039_p5_first_activation')],
]
const digest = data => createHash('sha256').update(data).digest('hex')
const total = db => Number(db.prepare('SELECT total_changes() AS count').get().count)

function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function resetMigrationRows(db) {
  const filters = [
    ['redemptions', "id GLOB 'migration:*-receipt:*'"],
    ['redeem_codes', "id GLOB 'migration:code:*'"],
    ['subscription_tokens', "id GLOB 'migration:access:*'"],
    ['user_plans', "id GLOB 'migration:binding:*' AND source='migration'"],
    ['plan_node_groups', "plan_id GLOB 'migration:template:*' OR plan_id GLOB 'migration:legacy-plan:*'"],
    ['plan_definitions', "(id GLOB 'migration:template:*' AND source_type='template') OR (id GLOB 'migration:legacy-plan:*' AND source_type='legacy_plan')"],
  ]
  const before = total(db)
  let removed = 0
  for (const [table, filter] of filters) removed += Number(db.prepare(`DELETE FROM ${table} WHERE ${filter}`).run().changes)
  if (total(db) - before !== removed) throw new Error('reset_affected_other_rows')
  return removed
}

export async function run(args, output = console) {
  let stage = 'arguments'
  try {
    const { values } = parseArgs({ args, options: {
      'export': { type: 'string' },
      'dry-run': { type: 'boolean' },
      'state': { type: 'string' },
      'resume': { type: 'boolean' },
      'reset-migration': { type: 'boolean' },
      'stop-after-backfill': { type: 'boolean' },
      'as-of': { type: 'string' },
    } })
    const dry = values['dry-run'] || !values.state
    const now = values['as-of'] ? Date.parse(values['as-of']) : Date.now()
    if (!values.export || !Number.isSafeInteger(now) || (dry && (values.state || values.resume || values['stop-after-backfill']))
      || (values.resume && !values.state)) throw new Error('invalid_arguments')
    const reset = Boolean(values['reset-migration'])
    const dump = readFileSync(values.export, 'utf8')
    const exportSha256 = digest(dump)
    const migrationSha256 = digest(schema + metadata + backfill + resolverMigrations.map(([, sql]) => sql).join(''))
    const report = { mode: dry ? 'dry-run' : 'local', exportSha256, rounds: [], differences: [], manual: [] }
    const print = () => {
      report.differenceCount = report.differences.length
      report.manualCount = report.manual.length
      output.log(JSON.stringify(report, null, 2))
      return report.differenceCount || report.manualCount ? 1 : 0
    }

    stage = 'open_local_copy'
    if (!dry && !values.resume) closeSync(openSync(values.state, 'wx', 0o600))
    // SQLite never opens the source export as a database. Refuse existing paths
    // for fresh runs and require an initialized rehearsal marker when resuming.
    const db = new DatabaseSync(dry ? ':memory:' : values.state, { allowExtension: false })
    try {
      const readCheckpoint = () => db.prepare('SELECT * FROM phase7_rehearsal_checkpoint').get()
      let checkpoint
      if (values.resume) {
        stage = 'resume_checkpoint'
        checkpoint = readCheckpoint()
        if (!checkpoint || checkpoint.export_sha !== exportSha256 || checkpoint.migration_sha !== migrationSha256
          || !['schema', 'backfill'].includes(checkpoint.stage) || checkpoint.reset !== Number(reset) || (values['as-of'] && checkpoint.as_of !== now)) {
          throw new Error('checkpoint_mismatch')
        }
      } else {
        stage = 'import_export'
        db.exec('PRAGMA foreign_keys=OFF')
        transaction(db, () => db.exec(dump))
        db.exec('PRAGMA foreign_keys=ON')
        report.importedTables = db.prepare("SELECT count(*) AS count FROM sqlite_schema WHERE type='table'").get().count
        stage = 'schema'
        transaction(db, () => {
          db.exec(schema)
          const groupColumns = new Set(db.prepare('PRAGMA table_info(groups)').all().map(row => row.name))
          for (const statement of metadata.split('\n')) {
            const column = /^ALTER TABLE groups ADD COLUMN (\w+)/.exec(statement)?.[1]
            if (column && !groupColumns.has(column)) db.exec(statement)
          }
          const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
          for (const [table, sql] of resolverMigrations) {
            if (!hasTable.get(table)) db.exec(sql)
          }
          db.exec(`CREATE TABLE phase7_rehearsal_checkpoint (
            export_sha TEXT NOT NULL, migration_sha TEXT NOT NULL, reset INTEGER NOT NULL, as_of INTEGER NOT NULL,
            stage TEXT NOT NULL, inserted INTEGER NOT NULL DEFAULT 0, removed INTEGER NOT NULL DEFAULT 0
          )`)
          db.prepare("INSERT INTO phase7_rehearsal_checkpoint VALUES (?,?,?,?,'schema',0,0)")
            .run(exportSha256, migrationSha256, Number(reset), now)
        })
        checkpoint = readCheckpoint()
      }

      stage = 'source_preflight'
      report.asOf = new Date(checkpoint.as_of).toISOString()
      const worker = await loadResolvers()
      report.manual = preflight(db, worker.bindingConfig)
      if (report.manual.length) {
        report.stage = stage
        return print()
      } else {
        stage = 'backfill'
        transaction(db, () => {
          checkpoint = readCheckpoint()
          report.resumedAfterBackfill = Boolean(values.resume && checkpoint.stage === 'backfill')
          if (checkpoint.stage === 'backfill') return
          const removed = reset ? resetMigrationRows(db) : 0
          const before = total(db)
          db.exec(backfill)
          const inserted = total(db) - before
          db.prepare("UPDATE phase7_rehearsal_checkpoint SET stage='backfill',inserted=?,removed=?").run(inserted, removed)
          checkpoint = readCheckpoint()
        })
        report.removed = checkpoint.removed
        report.rounds.push({ round: 1, inserted: checkpoint.inserted, residual: null })
        report.stage = 'backfill'
        if (!values['stop-after-backfill']) {
          const validate = async () => {
            const reconciled = reconcile(db)
            const compared = await compareResolvers(db, readOnlyD1(db), worker, checkpoint.as_of)
            const foreignKeys = db.prepare('PRAGMA foreign_key_check').all().map(row => ({ kind: 'foreign_key_violation', ...row }))
            return { ...reconciled, users: compared.users, links: compared.links, bindings: compared.bindings,
              differences: [...reconciled.differences, ...compared.differences, ...foreignKeys], manual: compared.manual }
          }
          stage = 'validate'
          const first = await validate()
          report.rounds[0].residual = first.differences.length
          report.rounds[0].manual = first.manual.length
          Object.assign(report, first)
          if (!first.differences.length && !first.manual.length) {
            stage = 'maintenance_window_replay'
            // The local export is frozen. Running 0033 again simulates the final
            // catch-up and must leave the previously verified snapshot unchanged.
            const replayed = transaction(db, () => {
              const before = total(db)
              db.exec(backfill)
              if (total(db) !== before) throw new Error('non_idempotent_replay')
              return total(db) - before
            })
            stage = 'verify_after_replay'
            const final = await validate()
            report.rounds.push({ round: 2, inserted: replayed, residual: final.differences.length, manual: final.manual.length })
            Object.assign(report, final)
            report.stage = final.differences.length || final.manual.length ? stage : 'verified'
          } else {
            report.stage = stage
          }
        }
        return print()
      }
    } finally {
      db.close()
    }
  } catch (error) {
    // SQL engines can include source values in diagnostics. Report the stage and
    // error class only, never the dump text, credentials or raw SQL errors.
    const reason = ['invalid_arguments', 'checkpoint_mismatch', 'reset_affected_other_rows', 'non_idempotent_replay']
      .includes(error.message) ? error.message : error.code ?? error.name
    output.error(JSON.stringify({ stage, reason }))
    return 1
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = await run(process.argv.slice(2))
}
