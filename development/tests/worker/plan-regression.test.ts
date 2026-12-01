import { env, exports } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import schema from '../../../migrations/0031_plan_schema.sql?raw'
import schemaDown from '../../../migrations/down/0031_plan_schema.down.sql?raw'
import groups from '../../../migrations/0032_group_metadata.sql?raw'
import { readCatalog } from '../../../worker/catalog/repository'
import { parseShareUri } from '../../../worker/import/uri'
import { EntitlementResolver, readPlanUser } from '../../../worker/plans/entitlements'
import { assignPlan, changeToken, createDefinition, mutateInstance, updateDefinition } from '../../../worker/plans/service'
import { installP5Schema, planFixtureReset, splitSqlStatements } from './d1'
import { createFixtureAccount, jsonRequest, login, setupContractedAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const actor = 'usr_1'
const now = Date.now() - 10_000
const clients = ['mihomo', 'clash', 'singbox', 'sing-box', 'surge', 'loon',
  'quantumultx', 'v2rayn', 'nekobox', 'shadowrocket', 'generic'] as const
let cookie: string
let groupId: string

const run = (sql: string) => db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))
const call = (path: string, init?: RequestInit) => exports.default.fetch(new URL(path, TEST_ORIGIN), init)
const admin = (path: string, body: unknown) => call(`/api/admin${path}`, withCookie(cookie, jsonRequest(body)))
const publicLink = (token: string, client: string) => call(`/s/${token}/${client}`)

beforeEach(async () => {
  await run(planFixtureReset(schemaDown))
  await setupContractedAdmin()
  await run(schema)
  await installP5Schema(db)
  const columns = await db.prepare('PRAGMA table_info(groups)').all<{ name: string }>()
  if (!columns.results.some(column => column.name === 'enabled')) await run(groups)
  await createFixtureAccount('member', 'a synthetic test password')
  cookie = await login()
  const credentials = btoa('aes-128-gcm:fixture')
  const source = await admin('/catalog/sources', {
    name: 'Fixture source', type: 'manual', content: `ss://${credentials}@one.test:8388#Same`,
  })
  expect(source.status).toBe(201)
  const catalog = await readCatalog(env)
  const group = await admin('/catalog/groups', {
    name: 'Regression group', sourceIds: [], includedNodeIds: [catalog.nodes[0].id], excludedNodeIds: [], nodeOrder: [],
  })
  expect(group.status).toBe(201)
  groupId = (await group.json<{ group: { id: string } }>()).group.id
})

const definition = () => createDefinition(db, {
  nodeGroupIds: [groupId], name: 'Regression plan', description: '', enabled: true, remark: null, durationSeconds: 30 * 86400,
}, actor)
const grant = (planId: string, expiresAt: number) =>
  assignPlan(env, actor, planId, { durationMode: 'custom', startsAt: now - 1000, expiresAt }, actor, now)

function expectNodes(client: string, body: string, count: number) {
  if (client === 'mihomo' || client === 'clash') {
    expect((parseYaml(body) as { proxies: { name: string }[] }).proxies).toHaveLength(count)
    return
  }
  if (client === 'singbox' || client === 'sing-box') {
    const outbounds = (JSON.parse(body) as { outbounds: Array<{ type: string; outbounds?: string[] }> }).outbounds
    const selector = outbounds.find(outbound => outbound.type === 'selector')!
    expect(selector.outbounds).toEqual(count ? ['Same'] : ['direct'])
    return
  }
  if (client === 'surge' || client === 'loon') {
    expect(body.includes('Same =')).toBe(count > 0)
    return
  }
  const text = ['v2rayn', 'nekobox', 'shadowrocket', 'generic'].includes(client) ? atob(body) : body
  if (count === 0) {
    expect(text.trim()).toBe('')
    return
  }
  expect(parseShareUri(text.trim()).protocol).toBe('shadowsocks')
}

it('grants two instances and two independent package tokens when one plan is assigned twice', async () => {
  const plan = await definition()
  const first = await grant(plan.id, now + 120_000)
  const second = await grant(plan.id, now + 240_000)
  expect(first.instance.id).not.toBe(second.instance.id)
  expect(first.token).not.toBe(second.token)
  const tokens = await db.prepare(`SELECT user_plan_id, token_digest FROM subscription_tokens
    WHERE scope='package' AND user_plan_id IN (?,?) ORDER BY user_plan_id`)
    .bind(first.instance.id, second.instance.id).all<{ user_plan_id: string; token_digest: string }>()
  expect(tokens.results.map(row => row.user_plan_id).sort()).toEqual([first.instance.id, second.instance.id].sort())
  expect(new Set(tokens.results.map(row => row.token_digest)).size).toBe(2)

  // Each package link resolves only its own instance, so the two outputs stay isolated.
  expectNodes('clash', await (await publicLink(first.token!, 'clash')).text(), 1)
  expectNodes('clash', await (await publicLink(second.token!, 'clash')).text(), 1)

  // Resetting one package token invalidates only that link.
  const reset = await admin(`/user-plans/${first.instance.id}/reset-token`, {})
  expect(reset.status).toBe(200)
  expect((await publicLink(first.token!, 'clash')).status).toBe(404)
  expect((await publicLink(second.token!, 'clash')).status).toBe(200)
  expect(await db.prepare("SELECT count(*) AS count FROM subscription_tokens WHERE scope='package' AND revoked_at IS NULL")
    .first<number>('count')).toBe(2)
})

it('keeps a historical instance expiry when the plan default duration changes', async () => {
  const plan = await definition()
  const granted = await assignPlan(env, actor, plan.id, { durationMode: 'inherit', startsAt: now }, actor, now)
  expect(granted.instance.expires_at! - granted.instance.starts_at).toBe(30 * 86400 * 1000)
  const originalExpiry = granted.instance.expires_at
  await updateDefinition(db, plan.id, 1, { durationSeconds: 7 * 86400 }, actor)
  const reread = await db.prepare('SELECT starts_at, expires_at FROM user_plans WHERE id=?')
    .bind(granted.instance.id).first<{ starts_at: number; expires_at: number }>()
  expect(reread).toEqual({ starts_at: granted.instance.starts_at, expires_at: originalExpiry })
  // A later assignment of the same plan uses the new default without touching the old instance.
  const later = await assignPlan(env, actor, plan.id, { durationMode: 'inherit', startsAt: now }, actor, now)
  expect(later.instance.expires_at! - later.instance.starts_at).toBe(7 * 86400 * 1000)
})

it('parses every supported client format from plan links for valid and empty subscriptions', async () => {
  const plan = await definition()
  const grantRow = await grant(plan.id, now + 120_000)
  const { raw: aggregate } = await changeToken(env, actor, null, actor, 'copy')

  for (const client of clients) {
    for (const [label, token] of [['package', grantRow.token!], ['aggregate', aggregate]] as const) {
      const response = await publicLink(token, client)
      expect(response.status, `${client} ${label}`).toBe(200)
      expectNodes(client, await response.text(), 1)
    }
  }

  // Once the only instance expires, both links must serve a legal empty document
  // in every format instead of an error.
  await mutateInstance(db, grantRow.instance.id, { action: 'patch', expiresAt: now - 500 }, actor, 1, now)
  expect(await readPlanUser(db, actor)).not.toBeNull()
  for (const client of clients) {
    for (const [label, token] of [['package', grantRow.token!], ['aggregate', aggregate]] as const) {
      const response = await publicLink(token, client)
      expect(response.status, `${client} ${label} empty`).toBe(200)
      expectNodes(client, await response.text(), 0)
    }
  }
})

it('deduplicates shared node IDs and preserves the aggregate token across instance lifecycle changes', async () => {
  const source = await admin('/catalog/sources', {
    name: 'Exclusive source', type: 'manual',
    content: `ss://${btoa('aes-128-gcm:fixture')}@two.test:8388#Exclusive`,
  })
  expect(source.status).toBe(201)
  const catalog = await readCatalog(env)
  const exclusive = catalog.nodes.find(node => node.displayName === 'Exclusive')!
  const shared = catalog.nodes.find(node => node.displayName === 'Same')!
  const group = await admin('/catalog/groups', {
    name: 'Exclusive group', sourceIds: [], includedNodeIds: [exclusive.id], excludedNodeIds: [], nodeOrder: [],
  })
  expect(group.status).toBe(201)
  const { group: { id: exclusiveGroup } } = await group.json<{ group: { id: string } }>()

  const plan = await definition()
  const other = await definition()
  await updateDefinition(db, other.id, other.version, { nodeGroupIds: [groupId, exclusiveGroup] }, actor)
  // Starts 1s before the granted instance so the instant before the grant starts is observable.
  await assignPlan(env, actor, plan.id, { durationMode: 'permanent', startsAt: now - 2000 }, actor, now)
  const end = Date.now() + 120_000
  const { instance, token } = await grant(other.id, end)
  const user = (await readPlanUser(db, actor))!
  const resolver = new EntitlementResolver(db)
  const resolved = async (time: number, id: string | null = null) =>
    (await resolver.resolve(user, id, time)).nodes.map(node => node.id).sort()
  expect(await resolved(instance.starts_at - 1)).toEqual([shared.id])
  expect(await resolved(instance.starts_at)).toEqual([shared.id, exclusive.id].sort())
  expect(await resolved(end - 1)).toEqual([shared.id, exclusive.id].sort())
  expect(await resolved(end)).toEqual([shared.id])
  expect(await resolved(end, instance.id)).toEqual([])

  const { raw: aggregate } = await changeToken(env, actor, null, actor, 'copy')
  const expectAggregate = async (count: number) => {
    const response = await publicLink(aggregate, 'clash')
    expect(response.status).toBe(200)
    expectNodes('clash', await response.text(), count)
  }
  await expectAggregate(2)
  await mutateInstance(db, instance.id, { action: 'pause' }, actor)
  await expectAggregate(1)
  expectNodes('clash', await (await publicLink(token!, 'clash')).text(), 0)
  await mutateInstance(db, instance.id, { action: 'resume' }, actor)
  await expectAggregate(2)
  await mutateInstance(db, instance.id, { action: 'patch', expiresAt: now - 500 }, actor)
  await expectAggregate(1)
  expectNodes('clash', await (await publicLink(token!, 'clash')).text(), 0)
  await mutateInstance(db, instance.id, { action: 'patch', expiresAt: end }, actor)
  await expectAggregate(2)
  await mutateInstance(db, instance.id, { action: 'revoke' }, actor)
  await expectAggregate(1)
  expect((await publicLink(token!, 'clash')).status).toBe(404)
  expect((await changeToken(env, actor, null, actor, 'copy')).raw).toBe(aggregate)

  const { raw: reset } = await changeToken(env, actor, null, actor, 'reset')
  expect((await publicLink(aggregate, 'clash')).status).toBe(404)
  expectNodes('clash', await (await publicLink(reset, 'clash')).text(), 1)
})
