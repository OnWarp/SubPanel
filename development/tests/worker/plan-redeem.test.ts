import { readCatalog } from '../../../worker/catalog/repository'
import { windowStartFor } from '../../../worker/accounts/rate-limit'
import { app } from '../../../worker/app'
import { toBase64Url } from '../../../worker/platform/crypto'
import { EntitlementResolver, readPlanUser } from '../../../worker/plans/entitlements'
import { findRedeemCode, generateRedeemCodes, generateRedeemInput, listCodeRedemptions, listRedeemCodes, redeemForUser, redeemStatements } from '../../../worker/plans/redeem'
import { assignPlan, createDefinition, updateDefinition } from '../../../worker/plans/service'
import { normalizeCode } from '../../../shared/redemption-code'
import schema from '../../../migrations/0031_plan_schema.sql?raw'
import schemaDown from '../../../migrations/down/0031_plan_schema.down.sql?raw'
import groups from '../../../migrations/0032_group_metadata.sql?raw'
import mcpMigration from '../../../migrations/0050_mcp_admin.sql?raw'
import { tokenDigest } from '../../../worker/mcp/oauth'
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { installP5Schema, planFixtureReset, splitSqlStatements } from './d1'
import { createFixtureAccount, jsonRequest, login, setupContractedAdmin, TEST_ORIGIN, withCookie } from './helpers'

const db = env.DB
const actor = 'usr_1'
const password = 'a synthetic test password'
let bindings: Env
let adminCookie: string
let member: { id: string; cookie: string }
let other: { id: string; cookie: string }
let groupIds: string[]
let nodeIds: string[]

const run = (sql: string) => db.batch(splitSqlStatements(sql).map(statement => db.prepare(statement)))
const call = (path: string, cookie: string, body?: object, method = 'POST') => {
  const init = body === undefined
    ? withCookie(cookie, { method, headers: { origin: TEST_ORIGIN } })
    : jsonRequest(body, withCookie(cookie, { method }))
  return app.fetch(new Request(TEST_ORIGIN + path, init), bindings)
}
const counts = async (codeId: string) => ({
  used: await db.prepare('SELECT used_count AS count FROM redeem_codes WHERE id=?').bind(codeId).first<number>('count'),
  plans: await db.prepare('SELECT count(*) AS count FROM user_plans').first<number>('count'),
  redemptions: await db.prepare('SELECT count(*) AS count FROM redemptions').first<number>('count'),
  tokens: await db.prepare("SELECT count(*) AS count FROM subscription_tokens WHERE scope='package'").first<number>('count'),
})
const issue = async (planId: string, overrides: Record<string, unknown> = {}) => {
  const created = await generateRedeemCodes(bindings, actor, generateRedeemInput.parse({ planId, ...overrides }))
  return { ...created.codes[0], batchId: created.batchId }
}
const redeem = (code: string, userId = member.id, requestId = crypto.randomUUID()) =>
  redeemForUser(bindings, userId, code, requestId, undefined, 0)
const failure = async (promise: Promise<unknown>) => {
  try {
    await promise
    return ''
  } catch (error) {
    return error instanceof Error && 'code' in error ? String(error.code) : ''
  }
}

beforeEach(async () => {
  await run(planFixtureReset(schemaDown))
  await setupContractedAdmin()
  await run(schema)
  await installP5Schema(db)
  const columns = await db.prepare('PRAGMA table_info(groups)').all<{ name: string }>()
  if (!columns.results.some(column => column.name === 'enabled')) await run(groups)
  bindings = { ...env, P5_REDEMPTION_FINGERPRINT_KEY: toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
    REDEMPTION_HMAC_KEYS: JSON.stringify({ active: 'v1', keys: { v1: toBase64Url(crypto.getRandomValues(new Uint8Array(32))) } }) }
  const created = await (await createFixtureAccount('member', password)).json<{ user: { id: string } }>()
  const second = await (await createFixtureAccount('other', password)).json<{ user: { id: string } }>()
  adminCookie = await login()
  member = { id: created.user.id, cookie: await login('member', password) }
  other = { id: second.user.id, cookie: await login('other', password) }
  const admin = (path: string, body: unknown) => call(`/api/admin${path}`, adminCookie, body)
  const credentials = btoa('aes-128-gcm:fixture')
  const source = await admin('/catalog/sources', {
    name: 'Fixture source', type: 'manual',
    content: `ss://${credentials}@one.test:8388#Same\nss://${credentials}@two.test:8388#Second`,
  })
  expect(source.status).toBe(201)
  const catalog = await readCatalog(env)
  nodeIds = catalog.nodes.map(node => node.id)
  groupIds = []
  for (const nodeId of nodeIds) {
    const response = await admin('/catalog/groups', {
      name: nodeId, sourceIds: [], includedNodeIds: [nodeId], excludedNodeIds: [], nodeOrder: [],
    })
    expect(response.status).toBe(201)
    groupIds.push((await response.json<{ group: { id: string } }>()).group.id)
  }
})

async function plan(durationSeconds: number | null = 30 * 86400, nodeGroupIds = [groupIds[0]]) {
  return createDefinition(db, {
    nodeGroupIds, name: 'Redeem plan', description: '', enabled: true, remark: null, durationSeconds,
  }, actor)
}

it('creates a new instance per successful redeem and replays the same idempotency key once', async () => {
  const definition = await plan()
  const code = await issue(definition.id, { maxUses: 2, perUserLimit: 2 })
  const key = crypto.randomUUID()
  const first = await redeem(code.code, member.id, key)
  const replay = await redeem(code.code, member.id, key)
  const rename = await call(`/api/admin/users/${member.id}`, adminCookie, { username: 'renamed-member' }, 'PATCH')
  expect(rename.status).toBe(200)
  const second = await redeem(code.code)
  const assigned = await assignPlan(env, member.id, definition.id, { durationMode: 'inherit' }, actor)
  expect(replay).toMatchObject({ replayed: true, redemptionId: first.redemptionId, token: first.token, instance: { id: first.instance.id } })
  expect(second.instance.id).not.toBe(first.instance.id)
  expect(second.replayed).toBe(false)
  expect(assigned.instance.id).not.toBe(first.instance.id)
  expect(assigned.instance.source).toBe('admin')
  expect(first.instance.source).toBe('redeem')
  const stored = await db.prepare('SELECT expires_at FROM user_plans WHERE id=?').bind(first.instance.id).first<number>('expires_at')
  expect(stored).toBe(first.instance.expires_at)
  expect(await counts(code.id)).toMatchObject({ used: 2, plans: 3, redemptions: 2, tokens: 3 })
  expect(await db.prepare("SELECT count(*) AS count FROM subscription_tokens WHERE scope='aggregate'").first<number>('count')).toBe(0)
  const otherCode = await issue(definition.id)
  expect(await failure(redeem(otherCode.code, member.id, key))).toBe('CONFLICT')
  expect(await counts(otherCode.id)).toMatchObject({ used: 0, redemptions: 2 })
  const httpReplay = await call('/api/me/redeem', member.cookie, { code: code.code, idempotencyKey: key })
  expect(httpReplay.status).toBe(200)
  expect(await httpReplay.json()).toMatchObject({ replayed: true, instance: { id: first.instance.id, source: 'redeem' } })
  const audit = await db.prepare("SELECT action, detail FROM audit_logs WHERE action LIKE 'plan.%'").all()
  const text = JSON.stringify(audit.results)
  expect(text).not.toContain(normalizeCode(code.code))
  expect(text).not.toContain(first.token)
})

it('lets only one concurrent redeem consume the last use and rolls a failed write all the way back', async () => {
  const definition = await plan(60)
  const code = await issue(definition.id, { maxUses: 1 })
  const results = await Promise.all(Array.from({ length: 8 }, () => redeem(code.code).then(() => 'ok', error =>
    error instanceof Error && 'code' in error ? String(error.code) : 'error')))
  expect(results.filter(result => result === 'ok')).toEqual(['ok'])
  expect(results.filter(result => result === 'CODE_EXHAUSTED')).toHaveLength(7)
  expect(await counts(code.id)).toEqual({ used: 1, plans: 1, redemptions: 1, tokens: 1 })

  const fresh = await issue(definition.id, { maxUses: 1 })
  const normalized = normalizeCode(fresh.code)
  const loaded = await findRedeemCode(bindings, normalized!)
  const prepared = await redeemStatements(bindings, member.id, loaded!, crypto.randomUUID(), Date.now())
  prepared.statements.push(db.prepare("INSERT INTO system_settings(key, value, updated_at) SELECT 'plan_write_conflict', NULL, ''"))
  await expect(db.batch(prepared.statements)).rejects.toThrow(/NOT NULL constraint failed: system_settings.value/)
  expect(await counts(fresh.id)).toMatchObject({ used: 0, plans: 1, redemptions: 1, tokens: 1 })
  const granted = await redeem(fresh.code)
  expect(granted.replayed).toBe(false)
  expect(await counts(fresh.id)).toMatchObject({ used: 1, plans: 2, redemptions: 2, tokens: 2 })
})

it('keeps code lifetime, duration snapshot and issued instances independent', async () => {
  const definition = await plan(30)
  const snap = await issue(definition.id, { maxUses: 4, perUserLimit: 4, validUntil: Date.now() + 86_400_000 })
  await updateDefinition(db, definition.id, 1, { durationSeconds: 10 }, actor)
  const inherited = await issue(definition.id, { durationMode: 'inherit', maxUses: 2, perUserLimit: 2 })
  const snapped = await redeem(snap.code)
  const latest = await redeem(inherited.code)
  expect(snapped.instance.expires_at! - snapped.instance.starts_at).toBe(30_000)
  expect(latest.instance.expires_at! - latest.instance.starts_at).toBe(10_000)
  expect(snapped.instance.expires_at).toBeLessThan(Date.now() + 86_400_000)
  await db.prepare('UPDATE redeem_codes SET enabled=0 WHERE id=?').bind(snap.id).run()
  const user = await readPlanUser(db, member.id)
  expect((await new EntitlementResolver(db).resolve(user!, snapped.instance.id, Date.now())).nodes.map(node => node.id)).toEqual([nodeIds[0]])
  expect(await failure(redeem(snap.code))).toBe('CODE_INVALID')
  const archived = await call(`/api/admin/redeem-codes/${snap.id}`, adminCookie, undefined, 'DELETE')
  expect(archived.status).toBe(200)
  expect(await archived.json()).toMatchObject({ archived: true, code: { enabled: false } })
  expect(await db.prepare('SELECT status FROM user_plans WHERE id=?').bind(snapped.instance.id).first<string>('status')).toBe('active')
  const closed = await issue(definition.id, { validFrom: Date.now() + 60_000 })
  const expired = await issue(definition.id)
  await db.prepare('UPDATE redeem_codes SET valid_until=? WHERE id=?').bind(Date.now() - 1, expired.id).run()
  const invalids = await Promise.all([closed.code, expired.code, 'not-a-code'].map(async value => {
    const response = await call('/api/me/redeem', member.cookie, { code: value, idempotencyKey: crypto.randomUUID() })
    expect(response.status).toBe(422)
    return response.json()
  }))
  expect(invalids[0]).toEqual(invalids[1])
  expect(invalids[1]).toEqual(invalids[2])
  expect(JSON.stringify(invalids[0])).not.toContain(normalizeCode(expired.code))
  const limited = await issue(definition.id, { maxUses: 2, perUserLimit: 1 })
  await redeem(limited.code)
  expect(await failure(redeem(limited.code))).toBe('CODE_USER_LIMIT')
  expect((await redeem(limited.code, other.id)).instance.user_id).toBe(other.id)
  expect(await counts(limited.id)).toMatchObject({ used: 2 })
  const pending = await issue(definition.id)
  await updateDefinition(db, definition.id, 2, {}, actor, true)
  expect(await failure(redeem(pending.code))).toBe('PLAN_NOT_ASSIGNABLE')
  expect(await counts(pending.id)).toMatchObject({ used: 0 })
})

it('keeps the selected groups fixed after definition edits', async () => {
  const definition = await plan(60, groupIds.slice(0, 1))
  const code = await issue(definition.id)
  const granted = await redeem(code.code)
  const user = (await readPlanUser(db, member.id))!
  const resolver = new EntitlementResolver(db)
  expect((await resolver.resolve(user, granted.instance.id, Date.now())).nodes.map(node => node.id)).toEqual([nodeIds[0]])
  await updateDefinition(db, definition.id, 1, { nodeGroupIds: groupIds }, actor)
  expect((await resolver.resolve(user, null, Date.now())).nodes.map(node => node.id)).toEqual([nodeIds[0]])
  expect(await db.prepare('SELECT count(*) AS count FROM subscription_tokens WHERE scope=? AND user_id=?')
    .bind('aggregate', member.id).first<number>('count')).toBe(0)
})

it('enforces admin masking, session ownership, csrf and attempt limits', async () => {
  const definition = await plan()
  const code = await issue(definition.id, { quantity: 2, maxUses: 3, perUserLimit: 2 })
  const listed = await listRedeemCodes(db, { limit: 10, offset: 0, planId: definition.id })
  const body = JSON.stringify(listed)
  expect(body).not.toContain(normalizeCode(code.code))
  expect(body).toContain(code.tail)
  expect(listed.every(row => row.masked === `••••${row.tail}` && !('code_digest' in row))).toBe(true)
  const unused = (await listRedeemCodes(db, { limit: 10, offset: 0 })).find(row => row.id !== code.id)!
  const removed = await call(`/api/admin/redeem-codes/${unused.id}`, adminCookie, undefined, 'DELETE')
  expect(removed.status).toBe(204)
  expect(await db.prepare('SELECT id FROM redeem_codes WHERE id=?').bind(unused.id).first()).toBeNull()

  expect((await call('/api/me/redeem', '', { code: code.code, idempotencyKey: crypto.randomUUID() })).status).toBe(401)
  expect((await call(`/api/admin/redeem-codes/${code.id}/redemptions`, member.cookie, undefined, 'GET')).status).toBe(403)
  const forged = await call('/api/me/redeem', member.cookie, { code: code.code, idempotencyKey: crypto.randomUUID(), userId: other.id })
  expect(forged.status).toBe(403)
  expect(await forged.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
  expect(await counts(code.id)).toMatchObject({ used: 0, redemptions: 0 })
  const missingOrigin = await app.fetch(new Request(`${TEST_ORIGIN}/api/me/redeem`, {
    method: 'POST', headers: { cookie: member.cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ code: code.code, idempotencyKey: crypto.randomUUID() }),
  }), bindings)
  expect(missingOrigin.status).toBe(403)
  const key = crypto.randomUUID()
  const created = await call('/api/me/redeem', member.cookie, { code: code.code }, 'POST')
  expect(created.status).toBe(400)
  const header = await app.fetch(new Request(`${TEST_ORIGIN}/api/me/redeem`, jsonRequest({ code: code.code }, withCookie(member.cookie, {
    headers: { 'Idempotency-Key': key },
  }))), bindings)
  expect(header.status).toBe(201)
  const conflict = await app.fetch(new Request(`${TEST_ORIGIN}/api/me/redeem`, jsonRequest({ code: code.code, idempotencyKey: crypto.randomUUID() },
    withCookie(member.cookie, { headers: { 'Idempotency-Key': key } }))), bindings)
  expect(conflict.status).toBe(409)
  expect(await counts(code.id)).toMatchObject({ used: 1, redemptions: 1 })
  const records = await listCodeRedemptions(db, code.id, { limit: 10, offset: 0 })
  expect(records).toMatchObject([{ userId: member.id, requestId: key }])
  expect(JSON.stringify(records)).not.toContain(normalizeCode(code.code))
  const httpRecords = await call(`/api/admin/redeem-codes/${code.id}/redemptions`, adminCookie, undefined, 'GET')
  expect(httpRecords.status).toBe(200)
  expect(await httpRecords.json()).toMatchObject({ redemptions: [{ userId: member.id }] })

  const now = Math.floor(Date.now() / 1000)
  const start = windowStartFor(now, 600)
  await db.prepare(`INSERT INTO rate_limits (bucket, subject, window_start, count, expires_at) VALUES (?,?,?,?,?)
    ON CONFLICT(bucket, subject, window_start) DO UPDATE SET count=excluded.count`)
    .bind('plan_redeem_user', member.id, start, 30, start + 600).run()
  const limited = await call('/api/me/redeem', member.cookie, { code: code.code, idempotencyKey: crypto.randomUUID() })
  expect(limited.status).toBe(429)
  const generationStart = windowStartFor(now, 3600)
  await db.prepare(`INSERT INTO rate_limits (bucket, subject, window_start, count, expires_at) VALUES (?,?,?,?,?)
    ON CONFLICT(bucket, subject, window_start) DO UPDATE SET count=excluded.count`)
    .bind('plan_redeem_generation', actor, generationStart, 30, generationStart + 3600).run()
  expect((await call('/api/admin/redeem-codes', adminCookie, { planId: definition.id, quantity: 1 })).status).toBe(429)
  expect((await call('/api/admin/redeem-codes', adminCookie, { planId: definition.id, quantity: 101 })).status).toBe(422)
})

async function renewable(planId: string, expiry = Date.UTC(2032, 0, 31, 8)) {
  const { code } = await issue(planId)
  const { instance } = await redeem(code)
  await db.prepare('UPDATE user_plans SET expires_at=?,version=version+1 WHERE id=?').bind(expiry, instance.id).run()
  return instance.id
}

it('issues, previews, confirms and replays a renewal with a stable receipt across aliases and key rotation', async () => {
  const definition = await plan()
  const targetInstanceId = await renewable(definition.id)
  const beforeExpiry = Date.UTC(2032, 0, 31, 8)
  const afterExpiry = Date.UTC(2032, 1, 29, 8)
  const issueResponse = await call('/api/admin/redeem-codes', adminCookie,
    { planId: definition.id, purpose: 'renew', renewMonths: 1 })
  expect(issueResponse.status).toBe(201)
  const { batchId, codes: [{ code, id }] } = await issueResponse.json<{ batchId: string; codes: Array<{ code: string; id: string }> }>()
  const preview = await call('/api/me/plans/redeem/preview', member.cookie, { code, targetInstanceId })
  expect(preview.status).toBe(200)
  expect(await preview.json()).toMatchObject({
    purpose: 'renew', renewMonths: 1, candidates: [{ id: targetInstanceId }],
    prediction: { beforeExpiry, afterExpiry },
  })
  expect((await counts(id)).used).toBe(0)
  const idempotencyKey = crypto.randomUUID()
  const confirm = { code, targetInstanceId, idempotencyKey }
  expect((await call('/api/me/redeem', member.cookie, { code, idempotencyKey })).status).toBe(400)
  expect((await call('/api/me/redeem', other.cookie, confirm)).status).toBe(404)
  const state = () => db.prepare('SELECT starts_at, p5_snapshot_id FROM user_plans WHERE id=?').bind(targetInstanceId).first()
  const initial = await state()
  const response = await call('/api/me/plans/redeem', member.cookie, confirm)
  expect(response.status).toBe(201)
  const receipt = await response.json<{ redemptionId: string }>()
  expect(receipt).toMatchObject({ purpose: 'renew', effect: { targetInstanceId, beforeExpiry, afterExpiry }, replayed: false })
  expect(receipt).not.toHaveProperty('token')
  expect(await state()).toEqual(initial)
  expect(await listCodeRedemptions(db, id, { limit: 5, offset: 0, purpose: 'renew' })).toMatchObject([
    { id: receipt.redemptionId, userPlanId: null, targetInstanceId, beforeExpiry, afterExpiry },
  ])
  const originalKeyring = bindings.REDEMPTION_HMAC_KEYS
  bindings.REDEMPTION_HMAC_KEYS = JSON.stringify({ active: 'v2', keys: { v2: toBase64Url(crypto.getRandomValues(new Uint8Array(32))) } })
  const replay = await call('/api/me/redeem', member.cookie, confirm)
  expect(replay.status).toBe(200)
  expect(await replay.json()).toEqual({ ...receipt, replayed: true })
  const wrongRequest = await call('/api/me/redeem', member.cookie, { ...confirm, targetInstanceId: 'different' })
  expect(wrongRequest.status).toBe(409)
  bindings.REDEMPTION_HMAC_KEYS = originalKeyring
  const wrongCode = await issue(definition.id, { purpose: 'renew', renewMonths: 1 })
  expect((await call('/api/me/redeem', member.cookie, { ...confirm, code: wrongCode.code })).status).toBe(409)
  expect((await counts(id)).used).toBe(1)
  expect((await counts(wrongCode.id)).used).toBe(0)
  const disablePath = `/api/admin/redeem-code-batches/${batchId}/disable`
  expect((await call(disablePath, adminCookie, {})).status).toBe(204)
  expect((await call(disablePath, adminCookie)).status).toBe(204)
  expect(await db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action='plan.redeem_batch.disable' AND target_id=?")
    .bind(batchId).first('n')).toBe(1)
})

it.each([
  ['expires_at', 'past', 'TARGET_EXPIRED'],
  ['status', 'paused', 'TARGET_PAUSED'],
  ['status', 'revoked', 'TARGET_REVOKED'],
  ['expires_at', null, 'TARGET_PERMANENT'],
  ['p5_snapshot_id', null, 'TARGET_INELIGIBLE'],
  ['starts_at', 'future', 'ACTIVATION_REQUIRED'],
  ['plan_id', 'different', 'TARGET_INELIGIBLE'],
  ['archived_at', 'archived', 'TARGET_ARCHIVED'],
] as const)('rejects ineligible targets (%s=%s) without consuming a use', async (column, value, expected) => {
  const definition = await plan()
  const targetInstanceId = await renewable(definition.id)
  const issued = await issue(definition.id, { purpose: 'renew', renewMonths: 1 })
  if (column === 'archived_at') await updateDefinition(db, definition.id, 1, {}, actor, true)
  else {
    const changed = value === 'past' ? Date.now() : value === 'future' ? Date.now() + 60_000
      : value === 'different' ? (await plan()).id : value
    if (value === 'past') await db.prepare('UPDATE user_plans SET starts_at=? WHERE id=?').bind(Date.now() - 60_000, targetInstanceId).run()
    await db.prepare(`UPDATE user_plans SET ${column}=? WHERE id=?`).bind(changed, targetInstanceId).run()
  }
  const response = await call('/api/me/plans/redeem', member.cookie,
    { code: issued.code, targetInstanceId, idempotencyKey: crypto.randomUUID() })
  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({ error: { code: expected } })
  expect((await counts(issued.id)).used).toBe(0)
})

it('serializes two renewal codes on one target and rolls back if the renewal audit insert fails', async () => {
  const definition = await plan()
  const targetInstanceId = await renewable(definition.id)
  const issueRenewal = () => issue(definition.id, { purpose: 'renew', renewMonths: 1 })
  const first = await issueRenewal()
  const second = await issueRenewal()
  const confirm = (code: string) => call('/api/me/plans/redeem', member.cookie, { code, targetInstanceId, idempotencyKey: crypto.randomUUID() })
  const responses = await Promise.all([confirm(first.code), confirm(second.code)])
  expect(responses.map(response => response.status)).toEqual([201, 201])
  const receipts = await Promise.all(responses.map(response => response.json<{ effect: { beforeExpiry: number; afterExpiry: number } }>()))
  expect(receipts.map(receipt => receipt.effect.afterExpiry).sort()).toEqual([Date.UTC(2032, 1, 29, 8), Date.UTC(2032, 2, 29, 8)])
  const third = await issueRenewal()
  await db.prepare(`CREATE TRIGGER p5_test_reject_audit BEFORE INSERT ON audit_logs
    WHEN NEW.action='plan.instance.redeem_renew' BEGIN SELECT RAISE(ABORT,'fixture'); END;`).run()
  try {
    expect((await confirm(third.code)).status).toBe(500)
    expect((await counts(third.id)).used).toBe(0)
    expect(await db.prepare('SELECT expires_at FROM user_plans WHERE id=?').bind(targetInstanceId).first('expires_at'))
      .toBe(Date.UTC(2032, 2, 29, 8))
  } finally {
    await db.prepare('DROP TRIGGER p5_test_reject_audit').run()
  }
})

it('adds traffic, preserves the receipt on replay and revokes without returning a code use', async () => {
  const definition = await plan()
  await db.prepare("UPDATE plan_definitions SET source_type='legacy_plan', source_id='traffic-test', remark=? WHERE id=?")
    .bind(JSON.stringify({ old_traffic_gb: 2 }), definition.id).run()
  const target = (await redeem((await issue(definition.id)).code)).instance.id
  const pack = await issue(definition.id, { purpose: 'traffic', trafficBytes: 512 })
  const body = { code: pack.code, idempotencyKey: crypto.randomUUID(), targetInstanceId: target }
  const preview = await call('/api/me/plans/redeem/preview', member.cookie, { code: pack.code, targetInstanceId: target })
  expect(preview.status).toBe(200)
  expect(await preview.json()).toMatchObject({
    purpose: 'traffic', prediction: { beforeQuotaBytes: 2 * 1024 ** 3, quotaBytes: 2 * 1024 ** 3 + 512 },
  })
  const first = await call('/api/me/plans/redeem', member.cookie, body)
  expect(first.status).toBe(201)
  const { effect } = await first.json<{ effect: { grantId: string; addedBytes: number; quotaBytes: number } }>()
  expect(effect).toMatchObject({ addedBytes: 512, quotaBytes: 2 * 1024 ** 3 + 512 })
  const path = `/api/admin/traffic-grants/${effect.grantId}/revoke`
  const revoke = { reason: 'fixture correction', idempotencyKey: crypto.randomUUID() }
  expect((await call(path, member.cookie, revoke)).status).toBe(403)
  const revoked = await call(path, adminCookie, revoke)
  expect(revoked.status).toBe(200)
  const retry = await call(path, adminCookie, revoke)
  expect(retry.status).toBe(200)
  const webGrant = await revoked.json<{ id: string; bytes: number; revokeReason: string }>()
  expect(await retry.json()).toEqual(webGrant)
  expect(webGrant).toMatchObject({ id: effect.grantId, bytes: 512, revokeReason: revoke.reason })
  expect((await call(path, adminCookie, { ...revoke, idempotencyKey: crypto.randomUUID() })).status).toBe(409)
  const replay = await call('/api/me/redeem', member.cookie, body)
  expect(replay.status).toBe(200)
  expect(await replay.json()).toMatchObject({ replayed: true, effect })
  const detail = await call(`/api/me/plans/${target}`, member.cookie, undefined, 'GET')
  expect(await detail.json()).toMatchObject({ plan: { quotaBytes: 2 * 1024 ** 3, trafficGrants: [{ id: effect.grantId, effective: false }] } })
  expect((await counts(pack.id)).used).toBe(1)

  const secondPack = await issue(definition.id, { purpose: 'traffic', trafficBytes: 512 })
  const second = await call('/api/me/plans/redeem', member.cookie, {
    code: secondPack.code, idempotencyKey: crypto.randomUUID(), targetInstanceId: target,
  })
  expect(second.status).toBe(201)
  const { effect: { grantId } } = await second.json<{ effect: { grantId: string } }>()
  await run(mcpMigration)
  const resource = 'http://127.0.0.1:49158/mcp'
  const token = 'e'.repeat(64)
  const now = Date.now()
  await db.batch([
    db.prepare(`INSERT INTO system_settings(key,value,updated_at) VALUES ('mcp_enabled','true',?)
      ON CONFLICT(key) DO UPDATE SET value='true'`).bind(new Date(now).toISOString()),
    db.prepare(`INSERT INTO mcp_grants (id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
      SELECT 'traffic-parity', id, session_version, 'subpanel-sdk-local', ?, '["traffic_grants.revoke"]', '{"users":"all"}', ?, ?
      FROM users WHERE id=?`).bind(resource, now + 300_000, now, actor),
    db.prepare("INSERT INTO mcp_tokens(digest,grant_id,kind,expires_at) VALUES (?,'traffic-parity','access',?)")
      .bind(await tokenDigest(token), now + 300_000),
  ])
  const args = { grantId, reason: revoke.reason, key: crypto.randomUUID() }
  async function revokeThroughMcp() {
    const response = await app.fetch(new Request(resource, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'traffic_grants_revoke', arguments: args } }),
    }), bindings)
    expect(response.status).toBe(200)
    return (await response.json<{ result: { structuredContent?: object } }>()).result.structuredContent
  }
  const delegated = await revokeThroughMcp()
  expect(delegated).toEqual({ ...webGrant, id: grantId, revokedAt: expect.any(Number) })
  expect(await revokeThroughMcp()).toEqual(delegated)
  const audits = await db.prepare(`SELECT target_id, json_extract(detail,'$.source') AS source
    FROM audit_logs WHERE action='plan.traffic_grant.revoke' ORDER BY rowid`).all()
  expect(audits.results).toEqual([{ target_id: effect.grantId, source: 'web' }, { target_id: grantId, source: 'mcp' }])
})

it.each([
  [0, 1, 'QUOTA_UNLIMITED'],
  [null, 1, 'QUOTA_UNKNOWN'],
  [1, Number.MAX_SAFE_INTEGER, 'QUOTA_LIMIT'],
])('rejects ineligible traffic quota %s without consuming the code', async (legacyGb, added, errorCode) => {
  const definition = await plan()
  await db.prepare("UPDATE plan_definitions SET source_type='legacy_plan', source_id='quota-test', remark=? WHERE id=?")
    .bind(JSON.stringify({ old_traffic_gb: legacyGb }), definition.id).run()
  const target = (await redeem((await issue(definition.id)).code)).instance.id
  const pack = await issue(definition.id, { purpose: 'traffic', trafficBytes: added })
  const request = redeemForUser(bindings, member.id, pack.code, crypto.randomUUID(), undefined, 0, undefined, target)
  expect(await failure(request)).toBe(errorCode)
  expect((await counts(pack.id)).used).toBe(0)
})

it('requires explicit activation for package links, aggregate nodes and redemption receipts', async () => {
  const definition = await plan()
  const code = await issue(definition.id, { activationWindowSeconds: 3600 })
  const body = { code: code.code, idempotencyKey: crypto.randomUUID() }
  const first = await call('/api/me/plans/redeem', member.cookie, body)
  expect(first.status).toBe(201)
  const result = await first.json<{ instance: { id: string; activationDeadline: number; startsAt: number } }>()
  const { id } = result.instance
  expect(result).not.toHaveProperty('token')
  expect(result.instance).toMatchObject({ activationStatus: 'pending', status: 'pending', nodeCount: 0,
    activationDeadline: result.instance.startsAt + 3600000 })
  const user = (await readPlanUser(db, member.id))!
  const resolver = new EntitlementResolver(db)
  expect((await resolver.resolve(user, id, Date.now())).nodes).toEqual([])
  expect((await resolver.resolve(user, null, Date.now())).nodes).toEqual([])
  expect((await call('/api/me/subscriptions/copy', member.cookie, { instanceId: id })).status).toBe(409)
  const path = `/api/me/plans/${id}/activate`
  const activation = { idempotencyKey: crypto.randomUUID() }
  expect((await call(path, other.cookie, activation)).status).toBe(404)
  const activated = await call(path, member.cookie, activation)
  expect(activated.status).toBe(200)
  const response = await activated.json()
  expect(response).toMatchObject({ activationStatus: 'activated' })
  expect(await (await call(path, member.cookie, activation)).json()).toEqual(response)
  expect((await resolver.resolve(user, id, Date.now())).nodes).toHaveLength(1)
  expect((await resolver.resolve(user, null, Date.now())).nodes).toHaveLength(1)
  const replay = await (await call('/api/me/redeem', member.cookie, body)).json()
  expect(replay).not.toHaveProperty('token')
  expect(replay).toMatchObject({ replayed: true, instance: { activationStatus: 'activated' } })
  expect(await db.prepare("SELECT count(*) AS count FROM audit_logs WHERE action='plan.instance.activate' AND target_id=?")
    .bind(id).first<number>('count')).toBe(1)
})

it('expires activation at the exclusive subscription boundary while retaining the redemption', async () => {
  const { activateInstance } = await import('../../../worker/plans/activation')
  const definition = await plan(10)
  const code = await issue(definition.id, { activationWindowSeconds: 3600 })
  const start = Date.now() - 20000
  const grant = await redeemForUser(bindings, member.id, code.code, crypto.randomUUID(), undefined, 0, start)
  const { id, expires_at: end } = grant.instance
  expect(grant.instance.deadline_at).toEqual(end)
  expect(await failure(activateInstance(db, member.id, id, crypto.randomUUID(), end!))).toBe('ACTIVATION_EXPIRED')
  expect((await counts(code.id)).used).toBe(1)
  const detail = await call(`/api/me/plans/${id}`, member.cookie, undefined, 'GET')
  expect(await detail.json()).toMatchObject({ plan: { activationStatus: 'activationExpired', status: 'expired' } })
})

it('keeps traffic through early renewal and pause, and closes traffic on an expired instance correction', async () => {
  const { mutateInstance } = await import('../../../worker/plans/service')
  const definition = await plan()
  await db.prepare("UPDATE plan_definitions SET source_type='legacy_plan', source_id='expiry-test', remark=? WHERE id=?")
    .bind(JSON.stringify({ old_traffic_gb: 1 }), definition.id).run()
  const target = (await redeem((await issue(definition.id)).code)).instance.id
  const pack = await issue(definition.id, { purpose: 'traffic', trafficBytes: 512 })
  await redeemForUser(bindings, member.id, pack.code, crypto.randomUUID(), undefined, 0, undefined, target)
  const currentQuota = async () => {
    const response = await call(`/api/me/plans/${target}`, member.cookie, undefined, 'GET')
    return (await response.json<{ plan: { quotaBytes: number } }>()).plan.quotaBytes
  }
  const early = await mutateInstance(db, target, { action: 'renew', durationSeconds: 60 }, actor)
  expect(await currentQuota()).toBe(1024 ** 3 + 512)
  await mutateInstance(db, target, { action: 'pause' }, actor)
  expect(await currentQuota()).toBe(1024 ** 3)
  await mutateInstance(db, target, { action: 'resume' }, actor)
  expect(await currentQuota()).toBe(1024 ** 3 + 512)
  await mutateInstance(db, target, { action: 'renew', durationSeconds: 60 }, actor, undefined, early.expires_at!)
  expect(await currentQuota()).toBe(1024 ** 3)
  expect(await db.prepare('SELECT closed_at FROM p5_traffic_grants WHERE instance_id=?')
    .bind(target).first<number>('closed_at')).toBe(early.expires_at)
})

it('refuses user redemption while the site switch is closed, consuming no limits, then resumes (stage4)', async () => {
  const definition = await plan()
  const code = await issue(definition.id, { maxUses: 1 })
  const setRedeemAllowed = (value: boolean) =>
    db.prepare(`INSERT INTO system_settings (key, value, updated_at) VALUES ('user_settings.redeem_allowed', ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .bind(JSON.stringify(value), new Date().toISOString()).run()
  const rateCount = async () => Number((await db.prepare(
    `SELECT count(*) AS count FROM rate_limits WHERE bucket LIKE 'plan_redeem%'`).first<number>('count')) ?? 0)
  // Issuing the code consumes the generation bucket; that is the baseline.
  const baseline = await rateCount()

  await setRedeemAllowed(false)
  const preview = await call('/api/me/plans/redeem/preview', member.cookie, { code: code.code })
  expect(preview.status).toBe(403)
  expect(await (preview.json() as Promise<{ error: { code: string } }>)).toMatchObject({ error: { code: 'REDEEM_DISABLED' } })
  const blocked = await call('/api/me/redeem', member.cookie, { code: code.code, idempotencyKey: crypto.randomUUID() })
  expect(blocked.status).toBe(403)
  expect(await (blocked.json() as Promise<{ error: { code: string } }>)).toMatchObject({ error: { code: 'REDEEM_DISABLED' } })

  // The disabled period neither consumed the code nor touched the attempt limiter.
  expect(await counts(code.id)).toEqual({ used: 0, plans: 0, redemptions: 0, tokens: 0 })
  expect(await rateCount()).toBe(baseline)
  expect(await db.prepare(`SELECT count(*) AS count FROM rate_limits WHERE bucket LIKE 'plan_redeem_user'`)
    .first<number>('count')).toBe(0)

  // Re-allowing resumes the original validation and the code still redeems.
  await setRedeemAllowed(true)
  const resumed = await call('/api/me/plans/redeem/preview', member.cookie, { code: code.code })
  expect(resumed.status).toBe(200)
  const done = await call('/api/me/redeem', member.cookie, { code: code.code, idempotencyKey: crypto.randomUUID() })
  expect(done.status).toBe(201)
  expect(await counts(code.id)).toEqual({ used: 1, plans: 1, redemptions: 1, tokens: 1 })
})
