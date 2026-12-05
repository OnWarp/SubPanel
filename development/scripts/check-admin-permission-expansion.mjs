import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const root = new URL('../..', import.meta.url)
const current = JSON.parse(readFileSync(new URL('development/tests/fixtures/admin-tools.json', root), 'utf8'))
const gitOptions = { cwd: root, encoding: 'utf8' }
const baselineRef = process.env.SUBPANEL_ADMIN_PERMISSIONS_BASE
  ?? execFileSync('git', ['merge-base', 'HEAD', 'origin/main'], gitOptions).trim()
const baseline = JSON.parse(execFileSync('git', ['show', `${baselineRef}:development/tests/fixtures/admin-tools.json`], gitOptions))
const lockFile = new URL('development/tests/worker/admin-permission-expansion.test.ts', root)
const locked = new Map()
for (const match of readFileSync(lockFile, 'utf8').matchAll(/\['([a-z][a-z0-9_]*)',\s*'([^']*)',\s*'(read|write|high)',\s*'(safe|idempotency_key|approval)'\]/g)) {
  locked.set(match[1], { permission: match[2], risk: match[3], retry: match[4] })
}

const rank = { read: 0, write: 1, high: 2 }
const previous = new Map(baseline.map(item => [item.id, item]))
const expansions = []
const removed = baseline.filter(item => !current.some(next => next.id === item.id)).map(item => item.id)

function reasons(before, after) {
  if (!before) return ['new action']
  const found = []
  if (before.permission !== after.permission) found.push(`permission ${before.permission} -> ${after.permission}`)
  if ((rank[after.risk] ?? 9) > (rank[before.risk] ?? 9)) found.push(`risk ${before.risk} -> ${after.risk}`)
  if (after.risk !== 'read') {
    const beforeFields = Object.keys(before.inputSchema?.properties ?? {})
    const afterFields = Object.keys(after.inputSchema?.properties ?? {})
    const added = afterFields.filter(field => !beforeFields.includes(field))
    if (added.length) found.push(`writable fields +${added.join(',')}`)
    if (before.inputSchema?.additionalProperties === false && after.inputSchema?.additionalProperties !== false) {
      found.push('additionalProperties opened')
    }
    const required = new Set(after.inputSchema?.required ?? [])
    const relaxed = (before.inputSchema?.required ?? []).filter(field => !required.has(field))
    if (relaxed.length) found.push(`required relaxed ${relaxed.join(',')}`)
  }
  return found
}

for (const item of current) {
  const found = reasons(previous.get(item.id), item)
  if (found.length) expansions.push({ ...item, found })
}

console.log(`Permission expansion summary: ${expansions.length} expanded, ${removed.length} removed.`)
for (const item of expansions) {
  console.log(`+ ${item.id} ${item.found.join('; ')} permission=${item.permission} risk=${item.risk} retry=${item.retry}`)
}
for (const id of removed) console.log(`- ${id} removed`)

const missing = expansions.filter(item => {
  const row = locked.get(item.id)
  return !row || row.permission !== item.permission || row.risk !== item.risk || row.retry !== item.retry
})
if (missing.length) {
  console.error(`Expanded actions missing a locked permission test (${missing.length}):`)
  for (const item of missing) console.error(`  ${item.id} permission=${item.permission} risk=${item.risk} retry=${item.retry}`)
  console.error('Add a [id, permission, risk, retry] row to development/tests/worker/admin-permission-expansion.test.ts.')
  process.exit(1)
}
console.log(`Validated permission expansion tests for ${expansions.length} actions`)
