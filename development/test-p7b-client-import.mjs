// Phase 7-B client import regression against the live local dev server.
// Creates its own admin/member/plan/instances, then fetches every supported
// output format from both the aggregate and the package link, in the valid and
// the empty state, and parses each document with the real importers.
import { parse as parseYaml } from 'yaml'

const origin = process.env.SUBPANEL_ORIGIN ?? 'http://127.0.0.1:4173'
const adminPassword = 'correct horse battery staple'
const bootstrap = process.env.BOOTSTRAP_SECRET
const suffix = Math.random().toString(36).slice(2, 10)
const member = { username: `p7b-import-${suffix}`, password: 'p7b import password 123456' }

const clients = ['mihomo', 'clash', 'singbox', 'surge', 'loon', 'quantumultx', 'v2rayn', 'nekobox', 'shadowrocket', 'generic']

const jar = new Map()

async function call(path, init = {}) {
  const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
  const headers = { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) }
  const response = await fetch(new URL(path, origin), { ...init, headers })
  const text = await response.text()
  for (const value of response.headers.getSetCookie?.() ?? []) {
    const pair = value.split(';', 1)[0]
    const index = pair.indexOf('=')
    jar.set(pair.slice(0, index), pair.slice(index + 1))
  }
  return { status: response.status, ok: response.ok, text, json: () => (text ? JSON.parse(text) : null), contentType: response.headers.get('content-type') }
}

async function api(path, data, method = 'POST') {
  const result = await call(`/api${path}`, { method, body: data === undefined ? undefined : JSON.stringify(data) })
  if (!result.ok) throw new Error(`${method} ${path} -> ${result.status} ${result.text}`)
  return result.text ? result.json() : null
}

function parseOutput(client, text) {
  if (client === 'mihomo' || client === 'clash') {
    const doc = parseYaml(text)
    return { kind: 'yaml', proxies: doc.proxies ?? [], proxyGroups: doc['proxy-groups'] ?? [] }
  }
  if (client === 'singbox' || client === 'sing-box') {
    const doc = JSON.parse(text)
    return { kind: 'json', outbounds: doc.outbounds ?? [] }
  }
  if (client === 'surge' || client === 'loon') {
    // Only the [Proxy] section holds nodes; the [Proxy Group] line is a group.
    const proxySection = text.split('[Proxy Group]')[0]
    return { kind: 'text', proxies: proxySection.split('\n').filter(line => line.includes(' = ') && !line.trim().startsWith('#') && !line.startsWith('[')) }
  }
  const decoded = Buffer.from(text, 'base64').toString('utf8')
  return { kind: 'base64', links: decoded.split('\n').filter(Boolean) }
}

function nodeCount(parsed) {
  if (parsed.kind === 'yaml') return parsed.proxies.length
  if (parsed.kind === 'json') return parsed.outbounds.filter(outbound => outbound.type !== 'selector' && outbound.type !== 'urltest' && outbound.type !== 'direct').length
  return parsed.kind === 'text' ? parsed.proxies.length : parsed.links.length
}

async function main() {
  // Bootstrap the admin when a clean DB has none yet.
  const health = await call('/api/bootstrap')
  const boot = health.json()
  if (!boot.initialized) {
    await api('/setup', { username: 'Admin', password: adminPassword, setupSecret: bootstrap })
  }
  await api('/login', { username: 'admin', password: adminPassword })

  await api('/admin/system/registration', { mode: 'invite' }, 'PUT')
  const invite = await api('/admin/invites', {})
  const registered = await call('/api/register', {
    method: 'POST',
    body: JSON.stringify({ ...member, email: `${member.username}@example.com`, inviteCode: invite.invite.code }),
  })
  if (!registered.ok) throw new Error(`register -> ${registered.status} ${registered.text}`)
  await api('/login', { username: 'admin', password: adminPassword })

  const source = await api('/admin/catalog/sources', {
    name: `P7B import source ${suffix}`, type: 'manual',
    content: `ss://${Buffer.from('aes-128-gcm:fixture').toString('base64')}@import-${suffix}.example.com:8388#ImportNode`,
  })
  const group = await api('/admin/catalog/groups', {
    name: `P7B import group ${suffix}`, sourceIds: [source.source.id], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [],
  })
  const plan = await api('/admin/plans', {
    name: `P7B import plan ${suffix}`, description: '', nodeGroupIds: [group.group.id],
    durationSeconds: 30 * 86400, enabled: true, remark: null,
  })
  const code = await api('/admin/redeem-codes', { planId: plan.plan.id, quantity: 1, maxUses: 1, perUserLimit: 1, durationMode: 'snapshot' })

  await call('/api/login', { method: 'POST', body: JSON.stringify({ username: member.username, password: member.password }) })
  await api('/me/plans/redeem', { code: code.codes[0].code, idempotencyKey: crypto.randomUUID() })
  const subscriptions = await api('/me/subscriptions', undefined, 'GET')
  const packageId = subscriptions.packages[0].instanceId

  // The aggregate link is minted on first copy; the package link likewise.
  const aggregate = await api('/me/subscriptions/copy', { instanceId: null })
  const aggregateToken = new URL(aggregate.subscriptionUrl).pathname.split('/').pop()
  const packageLink = await api('/me/subscriptions/copy', { instanceId: packageId })
  const packageToken = new URL(packageLink.subscriptionUrl).pathname.split('/').pop()

  const rows = []
  for (const client of clients) {
    for (const [label, token] of [['aggregate', aggregateToken], ['package', packageToken]]) {
      const result = await call(`/s/${token}/${client}`)
      const parsed = result.ok ? parseOutput(client, result.text) : null
      rows.push({ state: 'valid', client, link: label, status: result.status, nodes: parsed ? nodeCount(parsed) : -1, parsable: parsed !== null })
    }
  }

  // Expire the only instance, then both links must still parse as legal empties.
  const overview = await api('/me/overview', undefined, 'GET')
  await api('/login', { username: 'admin', password: adminPassword })
  const adminPlans = await api(`/admin/users/${overview.user.id}/plans?limit=50`, undefined, 'GET')
  const instanceVersion = adminPlans.instances.find(row => row.id === packageId).version
  await api(`/admin/user-plans/${packageId}`,
    { version: instanceVersion, startsAt: Date.now() - 120_000, expiresAt: Date.now() - 60_000 }, 'PATCH')
  for (const client of clients) {
    for (const [label, token] of [['aggregate', aggregateToken], ['package', packageToken]]) {
      const result = await call(`/s/${token}/${client}`)
      const parsed = result.ok ? parseOutput(client, result.text) : null
      rows.push({ state: 'empty', client, link: label, status: result.status, nodes: parsed ? nodeCount(parsed) : -1, parsable: parsed !== null })
    }
  }

  const failures = rows.filter(row => !row.parsable || (row.state === 'valid' && row.nodes < 1) || (row.state === 'empty' && row.nodes !== 0))
  for (const row of rows) {
    console.log(`${row.state.padEnd(5)} ${row.client.padEnd(13)} ${row.link.padEnd(9)} status=${row.status} parsable=${row.parsable} nodes=${row.nodes}`)
  }
  console.log(`rows=${rows.length} failures=${failures.length}`)
  if (failures.length) {
    console.log(JSON.stringify(failures, null, 2))
    process.exit(1)
  }
}

main().catch(error => { console.error(error); process.exit(1) })
