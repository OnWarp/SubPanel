import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { activityContext, activityDay, cleanActivity, writeActivity, type ActivityEvent } from '../../../worker/activity/events'
import { app } from '../../../worker/app'
import { putRegistrationMode, putSetting } from '../../../worker/db/settings-repository'
import { putDomainRestrictionEnabled } from '../../../worker/domains/domain-service'
import { hashToken, randomToken } from '../../../worker/platform/crypto'
import { changeToken } from '../../../worker/plans/service'
import { installActivitySchema } from './d1'
import { ADMIN_PASSWORD, ADMIN_USERNAME, createFixtureAccount, installCodeCapture, jsonRequest, registerWithEmailCode, setupContractedPlansAdmin, TEST_ORIGIN, uninstallCodeCapture, withCookie } from './helpers'

const db = env.DB
const bindings = {
  ...env,
  P5_REDEMPTION_FINGERPRINT_KEY: randomToken(),
  REDEMPTION_HMAC_KEYS: JSON.stringify({ active: 'v1', keys: { v1: randomToken() } }),
}
const endpoint = '/api/admin/activity-events'
const actorId = 'usr_1'
const password = 'an activity fixture password'
let admin: string
let member: { id: string; cookie: string }

async function call(path: string, init?: RequestInit, database = db) {
  const tasks: Promise<unknown>[] = []
  const response = await app.fetch(new Request(new URL(path, TEST_ORIGIN), init), { ...bindings, DB: database },
    { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as unknown as ExecutionContext)
  await Promise.all(tasks)
  return response
}

const get = (path = endpoint, cookie = admin) => call(path, withCookie(cookie))
const post = (path: string, body: unknown) => call(path, jsonRequest(body, withCookie(admin)))

async function login(username: string, password: string) {
  const response = await call('/api/login', jsonRequest({ username, password }))
  expect(response.status).toBe(200)
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0]
  if (!cookie) throw new Error('Login did not return a session cookie')
  return cookie
}

const subscription: ActivityEvent = {
  type: 'subscription.fetch', subjectUserId: actorId, actorType: 'anonymous',
  outcome: 'returned', httpStatus: 200, clientName: 'unknown',
  details: { subscriptionType: 'aggregate', sourceTrust: 'unknown' },
}

beforeEach(async () => {
  installCodeCapture()
  await setupContractedPlansAdmin()
  await installActivitySchema()
  await putDomainRestrictionEnabled(db, false)
  const response = await createFixtureAccount('activity-member', password)
  const { user } = await response.json<{ user: { id: string } }>()
  admin = await login(ADMIN_USERNAME, ADMIN_PASSWORD)
  member = { id: user.id, cookie: await login('activity-member', password) }
})

async function fetchEvents() {
  const { results } = await db.prepare(`SELECT id, result.http_status, result.outcome, result.subject_user_id, result.details_json
    FROM activity_events result WHERE type='subscription.fetch' ORDER BY rowid`).all<{
    id: string; http_status: number; outcome: string; subject_user_id: string; details_json: string
  }>()
  return results.map(({ details_json, ...row }) => ({ ...row, details: JSON.parse(details_json) }))
}

async function createPlan(name: string, nodeGroupIds: string[] = []) {
  const response = await post('/api/admin/plan-definitions', { name, nodeGroupIds, durationSeconds: 3600 })
  expect(response.status).toBe(201)
  return (await response.json<{ plan: { id: string; version: number } }>()).plan
}

async function assign(planId: string, duration: { durationMode: 'inherit' } | { durationMode: 'custom'; startsAt: number; expiresAt: number }) {
  const response = await post(`/api/admin/users/${member.id}/plans`, { planId, ...duration })
  expect(response.status).toBe(201)
  return await response.json<{ instance: { id: string }; token: string }>()
}

async function expectSingleActorEvent(type: ActivityEvent['type'], actorType: 'admin' | 'user', actor: string, subject: string) {
  const { results } = await db.prepare(
    'SELECT type, actor_type, actor_id, subject_user_id FROM activity_events WHERE type=?',
  ).bind(type).all()
  expect(results).toEqual([{ type, actor_type: actorType, actor_id: actor, subject_user_id: subject }])
}

it('records one attributed event per user login, admin login and registration', async () => {
  await expectSingleActorEvent('user.login', 'user', member.id, member.id)
  await expectSingleActorEvent('admin.login', 'admin', actorId, actorId)

  await putRegistrationMode(db, 'invite')
  const invited = await post('/api/admin/invitations', { type: 'batch', count: 1 })
  expect(invited.status).toBe(201)
  const { invitations: [{ code: inviteCode }] } = await invited.json<{ invitations: { code: string }[] }>()
  const registered = await registerWithEmailCode({
    username: 'activity-register', password, email: 'activity-register@example.com', inviteCode,
  })
  expect(registered.status).toBe(201)
  const { user } = await registered.json<{ user: { id: string } }>()
  await expectSingleActorEvent('user.registered', 'user', user.id, user.id)
})

it('records one attributed event per plan assignment, redemption and revocation', async () => {
  const plan = await createPlan('Activity plan')
  const assigned = await assign(plan.id, { durationMode: 'inherit' })
  await expectSingleActorEvent('user_plan.assigned', 'admin', actorId, member.id)

  const issued = await post('/api/admin/redeem-codes', { planId: plan.id })
  expect(issued.status).toBe(201)
  const { codes: [{ code }] } = await issued.json<{ codes: { code: string }[] }>()
  const idempotencyKey = crypto.randomUUID()
  const redeem = () => call('/api/me/redeem', jsonRequest({ code, idempotencyKey }, withCookie(member.cookie)))
  expect((await redeem()).status).toBe(201)
  expect((await redeem()).status).toBe(200)
  await expectSingleActorEvent('user_plan.redeemed', 'user', member.id, member.id)

  await revoke(assigned.instance.id)
  await expectSingleActorEvent('user_plan.revoked', 'admin', actorId, member.id)
})

async function revoke(instanceId: string) {
  const response = await call(`/api/admin/user-plans/${instanceId}`,
    withCookie(admin, { method: 'DELETE', headers: { Origin: TEST_ORIGIN } }))
  expect(response.status).toBe(204)
}

it('records exactly one denied subscription fetch when a revoked plan token returns 404', async () => {
  const assigned = await assign((await createPlan('Revoked plan')).id, { durationMode: 'inherit' })
  await revoke(assigned.instance.id)

  expect((await call(`/s/${assigned.token}/clash`)).status).toBe(404)
  expect(await fetchEvents()).toMatchObject([
    { outcome: 'denied', http_status: 404, subject_user_id: member.id, details: { reason: 'revoked' } },
  ])
})

describe('activity event storage', () => {
  it('reuses the event ID on retry and honors both switches', async () => {
    const context = { ...activityContext(), ip: '203.0.113.42' }
    await writeActivity(db, context, subscription)
    expect(await db.prepare('SELECT count(*) AS n FROM activity_event_ips').first('n')).toBe(0)
    await putSetting(db, 'activity_log_collect_ip', true)
    await writeActivity(db, context, subscription)
    expect(await db.prepare('SELECT count(*) AS n FROM activity_event_ips').first('n')).toBe(0)
    const next = { ...activityContext(), ip: context.ip }
    await writeActivity(db, next, subscription)
    await writeActivity(db, next, subscription)
    expect(await fetchEvents()).toHaveLength(2)
    expect(await db.prepare('SELECT count(*) AS n FROM activity_event_ips').first('n')).toBe(1)
    await putSetting(db, 'activity_log_enabled', false)
    await writeActivity(db, activityContext(), subscription)
    expect(await fetchEvents()).toHaveLength(2)
  })

  it('authorizes both endpoints, masks list IPs and expires full IPs', async () => {
    const now = Date.now()
    await putSetting(db, 'activity_log_collect_ip', true)
    const recent = { ...activityContext(), ip: '203.0.113.42' }
    const old = { ...activityContext(), ip: '2001:db8::42', occurredAt: now - 8 * activityDay }
    await writeActivity(db, recent, subscription)
    await writeActivity(db, old, subscription)
    expect((await get(endpoint, member.cookie)).status).toBe(403)
    expect((await get(`${endpoint}/${recent.id}`, member.cookie)).status).toBe(403)
    const list = await get()
    expect(list.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await list.json()).toMatchObject({ events: [{ id: recent.id, ip: '203.0.113.*' }] })
    expect(await (await get(`${endpoint}/${recent.id}`)).json()).toMatchObject({ event: { ip: recent.ip } })
    expect(await (await get(`${endpoint}/${old.id}`)).json()).toMatchObject({ event: { ip: null } })
    await cleanActivity(db, now)
    expect(await db.prepare('SELECT event_id FROM activity_event_ips WHERE event_id=?').bind(old.id).first()).toBeNull()
    expect(await db.prepare('SELECT id FROM activity_events WHERE id=?').bind(old.id).first('id')).toBe(old.id)
  })

  it('uses a stable insertion watermark for older events written after the first page', async () => {
    const now = Date.now() - 1000
    const first = { ...activityContext(), occurredAt: now }
    const second = { ...activityContext(), occurredAt: now - 2 }
    await writeActivity(db, first, subscription)
    await writeActivity(db, second, subscription)
    const page = await (await get(`${endpoint}?limit=1`)).json<{ events: { id: string }[]; nextCursor: string }>()
    expect(page.events[0].id).toBe(first.id)
    expect(page.nextCursor).toBeTruthy()
    await writeActivity(db, { ...activityContext(), occurredAt: now - 1 }, subscription)
    const next = await get(`${endpoint}?limit=1&cursor=${encodeURIComponent(page.nextCursor)}`)
    expect(await next.json()).toMatchObject({ events: [{ id: second.id }], nextCursor: null })
  })

  it('scrubs identifiable event fields and IP on user deletion', async () => {
    await putSetting(db, 'activity_log_collect_ip', true)
    const context = { ...activityContext(), ip: '203.0.113.42' }
    await writeActivity(db, context, { ...subscription, details: { ...subscription.details, memberId: member.id } })
    const deleted = await call(`/api/admin/users/${member.id}`, withCookie(admin, { method: 'DELETE', headers: { Origin: TEST_ORIGIN } }))
    expect(deleted.status).toBe(200)
    expect(await (await get(`${endpoint}/${context.id}`)).json()).toMatchObject({
      event: { subject_user_id: null, actor_id: null, ip: null, details: {} },
    })
    expect(await db.prepare('SELECT event_id FROM activity_event_ips WHERE event_id=?').bind(context.id).first()).toBeNull()
  })
})

it('records plan snapshots only after commit and retains the original name on rename', async () => {
  const rejected = await post('/api/admin/plan-definitions', { name: 'Rejected', nodeGroupIds: ['absent'], durationSeconds: 3600 })
  expect(rejected.status).toBe(400)
  // Fail the transaction after service validation so a pre-commit emission would be visible.
  await db.prepare(`CREATE TRIGGER fixture_reject_plan BEFORE INSERT ON plan_definitions
    WHEN NEW.name='Rollback' BEGIN SELECT RAISE(ABORT, 'fixture abort'); END`).run()
  expect((await post('/api/admin/plan-definitions', { name: 'Rollback', nodeGroupIds: [], durationSeconds: 3600 })).status).toBeGreaterThanOrEqual(400)
  const plan = await createPlan('Original')
  const renamed = await call(`/api/admin/plan-definitions/${plan.id}`,
    jsonRequest({ name: 'Renamed', version: plan.version }, withCookie(admin, { method: 'PATCH' })))
  expect(renamed.status).toBe(200)
  const events = await get(`${endpoint}?category=management`)
  expect(await events.json()).toMatchObject({
    events: [{ type: 'plan.created', resource_id: plan.id, details: { planName: 'Original' } }],
  })
  expect(await db.prepare("SELECT count(*) AS n FROM activity_events WHERE type='plan.created'").first('n')).toBe(1)
})

it('records one event per attributed download, including legacy, member, 304, empty, expired and limited requests', async () => {
  const source = await post('/api/admin/catalog/sources', {
    name: 'Fixture source', type: 'manual', content: `ss://${btoa('aes-128-gcm:fixture')}@one.test:8388#One`,
  })
  expect(source.status).toBe(201)
  const nodeId = await db.prepare('SELECT id FROM nodes LIMIT 1').first<string>('id')
  const group = await post('/api/admin/catalog/groups', {
    name: 'Activity group', sourceIds: [], includedNodeIds: [nodeId], excludedNodeIds: [], nodeOrder: [],
  })
  expect(group.status).toBe(201)
  const { group: { id: groupId } } = await group.json<{ group: { id: string } }>()
  const plan = await createPlan('One node', [groupId])
  const active = await assign(plan.id, { durationMode: 'inherit' })
  const empty = await assign((await createPlan('Empty')).id, { durationMode: 'inherit' })
  const now = Date.now()
  const expired = await assign(plan.id, { durationMode: 'custom', startsAt: now - 10_000, expiresAt: now - 1000 })
  const { raw: aggregate } = await changeToken(env, member.id, null, actorId, 'copy')
  const legacy = randomToken()
  const shared = randomToken()
  const snapshot = crypto.randomUUID()
  const membership = crypto.randomUUID()
  await db.batch([
    db.prepare("INSERT INTO legacy_subscription_routes VALUES (?,'package',?,NULL)").bind(await hashToken(legacy), active.instance.id),
    db.prepare(`INSERT INTO p5_plan_snapshots(id,plan_id,definition_version,config_json,created_at,sharing_allowed)
      VALUES (?,?,1,?,?,1)`).bind(snapshot, plan.id, JSON.stringify({ groupIds: [groupId] }), now),
    db.prepare('UPDATE user_plans SET p5_snapshot_id=? WHERE id=?').bind(snapshot, active.instance.id),
    db.prepare(`INSERT INTO p5_subscription_memberships VALUES (?,?,?,?,'active',?,?,?,NULL,1)`)
      .bind(membership, active.instance.id, member.id, actorId, now - 1, now + activityDay, now),
    db.prepare('INSERT INTO p5_membership_tokens VALUES (?,?,?,NULL,?,NULL)')
      .bind(crypto.randomUUID(), membership, await hashToken(shared), now),
  ])
  const packagePath = `/s/${active.token}/clash`
  const downloaded = await call(packagePath, { headers: { 'user-agent': 'Clash/1.2.3 (Windows)' } })
  expect(downloaded.status).toBe(200)
  expect((await call(packagePath, { headers: { 'If-None-Match': downloaded.headers.get('ETag')! } })).status).toBe(304)
  expect((await call(`/s/${aggregate}?format=clash`)).status).toBe(200)
  expect((await call(`/sub/${legacy}/clash`)).status).toBe(200)
  expect((await call(`/sub/${shared}/clash`)).status).toBe(200)
  expect((await call(`/s/${empty.token}/clash`)).status).toBe(200)
  expect((await call(`/s/${expired.token}/clash`)).status).toBe(200)
  expect((await call(`/s/${active.token}/invalid-format`)).status).toBe(404)
  await call(packagePath, { method: 'HEAD' })
  await call(packagePath, { method: 'OPTIONS' })
  expect((await call(`/s/${randomToken()}/clash`)).status).toBe(404)
  const minute = Math.floor(Date.now() / 60_000) * 60
  await db.prepare(`INSERT OR REPLACE INTO rate_limits VALUES ('unified_subscription_subscription', ?, ?, 120, ?)`)
    .bind(await hashToken(`unified_subscription_subscription:user:${member.id}`), minute, minute + 60).run()
  expect((await call(packagePath)).status).toBe(429)
  const events = await fetchEvents()
  expect(events).toHaveLength(9)
  expect(events).toMatchObject([
    { outcome: 'returned', details: { subscriptionType: 'package', nodeCount: 1, clientVersion: '1.2.3', system: 'Windows' } },
    { outcome: 'not_modified', http_status: 304, details: { nodeCount: 1, bodyTransferred: false } },
    { outcome: 'returned', details: { subscriptionType: 'aggregate', planCount: 2 } },
    { outcome: 'returned', details: { subscriptionType: 'package' } },
    { outcome: 'returned', details: { subscriptionType: 'member', memberId: actorId } },
    { outcome: 'empty', details: { reason: 'no_nodes', nodeCount: 0 } },
    { outcome: 'empty', details: { reason: 'expired', nodeCount: 0 } },
    { outcome: 'denied', http_status: 404, details: { reason: 'invalid_format' } },
    { outcome: 'denied', http_status: 429, details: { reason: 'rate_limited' } },
  ])
  expect(JSON.stringify(events)).not.toContain(active.token)
})

it('still serves the subscription when its activity write fails once', async () => {
  const empty = await assign((await createPlan('Empty')).id, { durationMode: 'inherit' })
  const writes = new WeakSet<D1PreparedStatement>()
  let failed = false
  const flaky = {
    prepare(sql: string) {
      const statement = db.prepare(sql)
      if (!sql.includes('INSERT INTO activity_events')) return statement
      return { bind(...values: unknown[]) {
        const bound = statement.bind(...values)
        writes.add(bound)
        return bound
      } }
    },
    batch(statements: D1PreparedStatement[]) {
      if (!failed && statements.some(statement => writes.has(statement))) {
        failed = true
        return Promise.reject(new Error('temporary activity write error'))
      }
      return db.batch(statements)
    },
  } as D1Database
  expect((await call(`/s/${empty.token}/clash`, undefined, flaky)).status).toBe(200)
  expect(failed).toBe(true)
  expect(await fetchEvents()).toHaveLength(1)
})

afterEach(() => uninstallCodeCapture())
