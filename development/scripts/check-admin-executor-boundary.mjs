import { readFileSync, readdirSync, writeFileSync } from 'node:fs'

const root = new URL('../..', import.meta.url)
const worker = new URL('worker/', root)
const mapping = JSON.parse(readFileSync(new URL('development/tests/fixtures/admin-action-mapping.json', root), 'utf8'))
const gapFile = new URL('development/tests/fixtures/admin-executor-gaps.json', root)

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const url = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dir)
    if (entry.isDirectory()) walk(url, out)
    else if (entry.name.endsWith('.ts')) out.push(url)
  }
  return out
}

const files = walk(worker)
const sources = new Map(files.map(file => [file, expandMounts(readFileSync(file, 'utf8'))]))

function expandMounts(source) {
  const helper = source.match(/function mountPlanCollection\(prefix:[^{]*\{([\s\S]*?)\n\}/)
  if (!helper) return source
  const calls = [...source.matchAll(/mountPlanCollection\('([^']+)'\)/g)]
  return `${source}\n${calls.map(call => helper[1].replaceAll('${prefix}', call[1])).join('\n')}`
}

function constants(source) {
  const values = new Map()
  for (const match of source.matchAll(/const\s+([A-Za-z_]\w*)\s*=\s*'([^']*)'/g)) values.set(match[1], match[2])
  return values
}

function unquote(raw) {
  return raw.slice(1, -1)
}

function resolvePath(raw, values) {
  const trimmed = raw.trim()
  const added = trimmed.match(/^([A-Za-z_]\w*)\s*\+\s*(['"`][^'"`]*['"`])$/)
  if (added) return `${values.get(added[1]) ?? ''}${unquote(added[2])}`
  if ((trimmed.startsWith("'") || trimmed.startsWith('"')) && trimmed.endsWith(trimmed[0])) return unquote(trimmed)
  if (trimmed.startsWith('`') && trimmed.endsWith('`')) {
    return unquote(trimmed).replace(/\$\{([A-Za-z_]\w*)\}/g, (_, name) => values.get(name) ?? '')
  }
  return values.get(trimmed) ?? null
}

function functionBodies(source) {
  const bodies = new Map()
  const pattern = /(?:async\s+function|function)\s+([A-Za-z_]\w*)\s*\([^)]*\)\s*\{|const\s+([A-Za-z_]\w*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_]\w*)\s*=>/g
  for (const match of source.matchAll(pattern)) {
    const name = match[1] || match[2]
    const start = match.index + match[0].length
    const rest = source.slice(start)
    const end = rest.search(/\n(?:export\s+)?(?:async\s+)?function\s|\n(?:export\s+)?const\s+[A-Za-z_]/)
    bodies.set(name, rest.slice(0, end < 0 ? 1200 : end))
  }
  return bodies
}

const bodies = new Map()
for (const source of sources.values()) {
  for (const [name, body] of functionBodies(source)) {
    if (!bodies.has(name)) bodies.set(name, [])
    bodies.get(name).push(body)
  }
}

function reachesExecutor(text, depth = 0, seen = new Set()) {
  if (text.includes('executeWebAction')) return true
  if (depth >= 3) return false
  for (const match of text.matchAll(/\b([A-Za-z_]\w*)\b/g)) {
    const name = match[1]
    if (seen.has(name) || !bodies.has(name)) continue
    seen.add(name)
    if (bodies.get(name).some(body => reachesExecutor(body, depth + 1, seen))) return true
  }
  return false
}

const edges = [{ from: 'app', path: '', to: 'app' }]
for (const file of [...sources.keys()]) {
  const source = sources.get(file)
  const factory = source.match(/function (create\w+)\(\) \{\n {2}const routes = new Hono[\s\S]*?\n\}/)
  if (factory) sources.set(file, source.replace(factory[0], factory[0].replaceAll('routes.', `${factory[1]}.`)))
}
for (const source of sources.values()) {
  const values = constants(source)
  for (const match of source.matchAll(/(\w+)\.route\(\s*([^,\n]+?)\s*,\s*(\w+)\s*(\(\))?/g)) {
    const path = resolvePath(match[2], values)
    if (path === null) continue
    edges.push({ from: match[1], path, to: match[3] })
  }
}

const mounts = []
const queue = [{ router: 'app', prefix: '' }]
const visited = new Set(['app'])
while (queue.length) {
  const current = queue.shift()
  mounts.push(current)
  for (const edge of edges) {
    if (edge.from !== current.router || visited.has(edge.to)) continue
    visited.add(edge.to)
    queue.push({ router: edge.to, prefix: join(current.prefix, edge.path) })
  }
}

function join(prefix, path) {
  if (path === '/' || path === '') {
    const base = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix
    return base || '/'
  }
  const left = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix
  const right = path.startsWith('/') ? path : `/${path}`
  return `${left}${right}`.replace(/\/{2,}/g, '/')
}

const registrations = []
const pattern = /(\w+)\.(get|post|put|patch|delete)\(\s*([^,\n]+?)\s*,/g
for (const [file, source] of sources) {
  const values = constants(source)
  for (const match of source.matchAll(pattern)) {
    const path = resolvePath(match[3], values)
    if (!path) continue
    const next = source.slice(match.index + match[0].length).search(/\n\s*\w+\.(get|post|put|patch|delete)\(/)
    const body = source.slice(match.index, match.index + match[0].length + (next < 0 ? 800 : next))
    const prefixes = mounts.filter(item => item.router === match[1]).map(item => item.prefix)
    for (const prefix of prefixes) {
      registrations.push({
        endpoint: `${match[2].toUpperCase()} ${join(prefix, path)}`,
        file: file.pathname.split('/worker/')[1],
        reaches: reachesExecutor(body),
      })
    }
  }
}

const required = new Set(mapping.endpoints
  .filter(row => row.action !== null || row.reason === 'duplicate')
  .map(row => row.endpoint))
const gaps = registrations
  .filter(item => required.has(item.endpoint) && !item.reaches)
  .map(item => item.endpoint)
  .sort()
const unique = [...new Set(gaps)]
const missingRoutes = [...required].filter(endpoint => !registrations.some(item => item.endpoint === endpoint)).sort()

if (process.argv.includes('--write')) {
  writeFileSync(gapFile, JSON.stringify({ gaps: unique, unresolved: missingRoutes }, null, 2) + '\n')
}

const expected = JSON.parse(readFileSync(gapFile, 'utf8'))
const same = JSON.stringify(expected.gaps) === JSON.stringify(unique)
  && JSON.stringify(expected.unresolved) === JSON.stringify(missingRoutes)
if (!same) {
  console.error('Administrator routes bypass the shared executor, or a recorded gap was closed.')
  console.error(`Current gaps (${unique.length}): ${unique.join(', ') || 'none'}`)
  console.error(`Unresolved routes (${missingRoutes.length}): ${missingRoutes.join(', ') || 'none'}`)
  console.error('Review the handlers, then run node development/scripts/check-admin-executor-boundary.mjs --write')
  process.exit(1)
}
console.log(`Validated administrator executor boundary: ${unique.length} recorded gaps, ${missingRoutes.length} unresolved routes`)
