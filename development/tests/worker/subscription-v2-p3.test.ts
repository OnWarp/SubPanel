import { planRedeemLimits } from '../../../worker/plans/redeem-limits'
import { env } from 'cloudflare:workers'
import { formatCode, normalizeCode, redemptionAlphabet } from '../../../shared/redemption-code'
import { codeDigest, generateCode, matchesCodeTag, readKeyring } from '../../../worker/redemption/credentials'
import { beforeEach, expect, it } from 'vitest'
import { app } from '../../../worker/app'
import { toBase64Url } from '../../../worker/platform/crypto'
import { createFixtureAccount, jsonRequest, login, setupContractedPlansAdmin, TEST_ORIGIN, withCookie } from './helpers'

const codesPath = '/api/admin/redeem-codes'
const redeemPath = '/api/me/redeem'
const plansPath = '/api/admin/plan-definitions'
const catalog = '/api/admin/catalog'
const monthSeconds = 30 * 86400
const newKey = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)))
let oldKey: string
let bindings: Env

beforeEach(async () => {
  await setupContractedPlansAdmin()
  oldKey = newKey()
  bindings = { ...env, P5_REDEMPTION_FINGERPRINT_KEY: newKey(), REDEMPTION_HMAC_KEYS: JSON.stringify({ active: 'v1', keys: { v1: oldKey } }) }
})

function call(path: string, cookie: string, body?: object, method?: string) {
  const request = body ? jsonRequest(body, withCookie(cookie, { method })) : withCookie(cookie)
  return app.fetch(new Request(TEST_ORIGIN + path, request), bindings)
}

async function account(index: number) {
  const username = `redeemer-${index}`
  const password = crypto.randomUUID()
  const { user } = await (await createFixtureAccount(username, password)).json<{ user: { id: string } }>()
  return { id: user.id, cookie: await login(username, password) }
}

type Plan = { id: string; version: number }
type IssuedCode = { id: string; code: string; tail: string }
type Receipt = {
  redemptionId: string
  replayed: boolean
  instance: { id: string; planId: string; startsAt: number; expiresAt: number; status: string }
}

async function fixture() {
  const admin = await login()
  const sourceResponse = await call(`${catalog}/sources`, admin, {
    type: 'manual', name: 'Redemption test',
    content: `ss://${btoa(`aes-128-gcm:${crypto.randomUUID()}`)}@redemption.example.test:8388#Redemption`,
  })
  expect(sourceResponse.status).toBe(201)
  const { source } = await sourceResponse.json<{ source: { id: string } }>()
  const groupResponse = await call(`${catalog}/groups`, admin, {
    name: 'Redeem group', sourceIds: [source.id], includedNodeIds: [], excludedNodeIds: [], nodeOrder: [],
  })
  expect(groupResponse.status).toBe(201)
  const { group } = await groupResponse.json<{ group: { id: string } }>()
  const planResponse = await call(plansPath, admin, {
    name: 'Redeem monthly', durationSeconds: monthSeconds, nodeGroupIds: [group.id],
  })
  expect(planResponse.status).toBe(201)
  const { plan } = await planResponse.json<{ plan: Plan }>()
  const issue = async (overrides: object = {}) => {
    const response = await call(codesPath, admin, {
      planId: plan.id, quantity: 3, validUntil: Date.now() + 600_000, ...overrides,
    })
    expect(response.status).toBe(201)
    return response.json<{ batchId: string; codes: IssuedCode[] }>()
  }
  return { admin, plan, issue }
}

const request = (code: string) => ({ code, idempotencyKey: crypto.randomUUID() })
const redeem = (cookie: string, input: ReturnType<typeof request>) => call(redeemPath, cookie, input)

async function errorCode(response: Response, status: number, code: string) {
  expect(response.status).toBe(status)
  expect(await response.json()).toMatchObject({ error: { code } })
}

async function assertLedger(used: number, receipts: number, instances: number) {
  expect(await env.DB.prepare('SELECT sum(used_count) AS total FROM redeem_codes').first<number>('total')).toBe(used)
  expect(await env.DB.prepare('SELECT count(*) AS total FROM redemptions').first<number>('total')).toBe(receipts)
  expect(await env.DB.prepare("SELECT count(*) AS total FROM user_plans WHERE source='redeem'").first<number>('total')).toBe(instances)
}

it('normalizes both formats and checks newly generated HMAC tags', async () => {
  const { keys } = await readKeyring(bindings.REDEMPTION_HMAC_KEYS)
  const key = keys.get('v1')!
  const code = await generateCode(key)
  expect(code).toHaveLength(12)
  expect([...code].every(symbol => redemptionAlphabet.includes(symbol))).toBe(true)
  expect(await matchesCodeTag(key, code)).toBe(true)
  const altered = code.slice(0, -1) + (code.endsWith('2') ? '3' : '2')
  expect(await matchesCodeTag(key, altered)).toBe(false)

  const legacy = '23456789ABCDEFGHJKMNPQRSTVWX'
  expect(formatCode(legacy)).toBe('2345-6789-ABCD-EFGH-JKMN-PQRS-TVWX')
  for (const canonical of [code, legacy]) {
    expect(normalizeCode(canonical.toLowerCase())).toBe(canonical)
    expect(normalizeCode(`  ${formatCode(canonical).toLowerCase()}\n`)).toBe(canonical)
  }
  expect(normalizeCode('2345 6789 abcd-efgh-jkmn-pqrs-tvwx')).toBe(legacy)
  for (const invalid of ['2345-6789-ABC', '2345–6789-ABCD', '2345-6789-ABCO', '2345-6789-ABC0',
    '2345-6789-ABCI', '2345-6789-ABC1', '2345-6789-ABCl', '23-456789-ABCD', '2345 6789 ABCD',
    '2345-6789-ABCſ', '2345-6789-ABCU', '23456789ABCDEFGHJKMNPQRSTVWO', ' '.repeat(101) + code]) {
    expect(normalizeCode(invalid)).toBeNull()
  }
})

it('redeems a migrated 28-character code and rejects a short code with a false tag', async () => {
  const { issue } = await fixture()
  const holder = await account(1)
  const { keys } = await readKeyring(bindings.REDEMPTION_HMAC_KEYS)
  const key = keys.get('v1')!
  const { codes: [released] } = await issue({ quantity: 1 })
  const altered = normalizeCode(released.code)!.slice(0, -1) + (released.code.endsWith('2') ? '3' : '2')
  const replaceCode = async (canonical: string) => {
    await env.DB.prepare('UPDATE redeem_codes SET code_digest=?, tail=? WHERE id=?')
      .bind(await codeDigest(key, canonical), canonical.slice(-4), released.id).run()
  }
  await replaceCode(altered)
  await errorCode(await redeem(holder.cookie, request(altered)), 422, 'CODE_INVALID')
  const legacy = '23456789ABCDEFGHJKMNPQRSTVWX'
  await replaceCode(legacy)
  expect((await redeem(holder.cookie, request(formatCode(legacy).toLowerCase()))).status).toBe(201)
  await assertLedger(1, 1, 1)
})

it('snapshots code duration across plan edits and key rotation and protects receipts and audit data', async () => {
  const { admin, plan, issue } = await fixture()
  const holder = await account(1)
  const outsider = await account(2)
  const { batchId, codes } = await issue()
  expect(new Set(codes.map(({ code }) => code)).size).toBe(3)
  codes.forEach(({ code }) => expect(code).toMatch(/^[2-9A-HJ-KM-NP-TV-Z]{4}(?:-[2-9A-HJ-KM-NP-TV-Z]{4}){2}$/u))
  const list = await call(`${codesPath}?planId=${plan.id}`, admin)
  expect(list.status).toBe(200)
  const masked = await list.json<{ codes: { id: string; tail: string; batchId: string }[] }>()
  expect(masked.codes.map(({ tail }) => tail).sort()).toEqual(codes.map(({ tail }) => tail).sort())
  expect(masked.codes.every(code => code.batchId === batchId)).toBe(true)
  expect(JSON.stringify(masked)).not.toContain(codes[0].code)
  expect((await call(codesPath, holder.cookie)).status).toBe(403)
  expect((await redeem('', request(codes[0].code))).status).toBe(401)

  const edited = await call(`${plansPath}/${plan.id}`, admin, { version: plan.version, durationSeconds: 7 * 86400 }, 'PATCH')
  expect(edited.status).toBe(200)
  const { plan: updated } = await edited.json<{ plan: Plan }>()
  bindings = { ...bindings, REDEMPTION_HMAC_KEYS: JSON.stringify({ active: 'v2', keys: { v1: oldKey, v2: newKey() } }) }
  expect((await call(`${codesPath}/${codes[2].id}`, admin, { enabled: false }, 'PATCH')).status).toBe(200)
  await errorCode(await redeem(holder.cookie, request(codes[2].code)), 422, 'CODE_INVALID')

  const input = request(codes[0].code.toLowerCase())
  expect((await call(redeemPath, holder.cookie, { ...input, userId: outsider.id })).status).toBe(403)
  const response = await redeem(holder.cookie, input)
  expect(response.status).toBe(201)
  const receipt = await response.json<Receipt>()
  expect(receipt.instance).toMatchObject({ planId: plan.id, expiresAt: receipt.instance.startsAt + monthSeconds * 1000 })
  const ownerHistory = await call(`${codesPath}/${codes[0].id}/redemptions`, admin)
  expect(await ownerHistory.json()).toMatchObject({
    redemptions: [{ id: receipt.redemptionId, userId: holder.id, userPlanId: receipt.instance.id }],
  })
  expect((await call(`/api/me/plans/${receipt.instance.id}`, outsider.cookie)).status).toBe(404)
  await errorCode(await redeem(holder.cookie, { ...input, code: codes[1].code }), 409, 'CONFLICT')
  expect((await call(`${plansPath}/${plan.id}`, admin, { version: updated.version, enabled: false }, 'PATCH')).status).toBe(200)
  await errorCode(await redeem(holder.cookie, request(codes[1].code)), 409, 'PLAN_NOT_ASSIGNABLE')
  const replay = await redeem(holder.cookie, input)
  expect(replay.status).toBe(200)
  expect(await replay.json()).toMatchObject({ replayed: true, redemptionId: receipt.redemptionId, instance: { id: receipt.instance.id } })
  const audit = await env.DB.prepare('SELECT action,detail FROM audit_logs WHERE target_id IN (?,?)')
    .bind(batchId, receipt.instance.id).all()
  expect(audit.results.map(row => row.action).sort()).toEqual(['plan.instance.redeem', 'plan.redeem_code.create'])
  expect(JSON.stringify(audit.results)).not.toContain(codes[0].code)
})

it('accepts exactly one of ten concurrent users for a single-use code and replays with no duplicate writes', async () => {
  const { issue } = await fixture()
  const { codes: [{ code }] } = await issue({ quantity: 1 })
  const holders = []
  for (let index = 1; index <= 10; index += 1) holders.push(await account(index))
  const inputs = holders.map(() => request(code))
  const results = await Promise.all(holders.map((holder, index) => redeem(holder.cookie, inputs[index])))
  expect(results.map(({ status }) => status).sort()).toEqual([201, ...Array.from({ length: 9 }, () => 409)])
  const index = results.findIndex(({ ok }) => ok)
  const receipt = await results[index].json<Receipt>()
  const repeats = await Promise.all(Array.from({ length: 5 }, () => redeem(holders[index].cookie, inputs[index])))
  for (const repeat of repeats) {
    expect(repeat.status).toBe(200)
    expect(await repeat.json()).toEqual({ ...receipt, replayed: true })
  }
  await assertLedger(1, 1, 1)
  expect(await env.DB.prepare("SELECT count(*) AS total FROM audit_logs WHERE action='plan.instance.redeem'").first()).toEqual({ total: 1 })
})

it('deduplicates simultaneous retries and rolls back the claim, instance and history on audit failure', async () => {
  const { issue } = await fixture()
  const holder = await account(1)
  const { codes: [{ id, code }] } = await issue({ quantity: 1, maxUses: 2 })
  const input = request(code)
  await env.DB.prepare(`CREATE TRIGGER fail_redemption_audit BEFORE INSERT ON audit_logs
    WHEN NEW.action='plan.instance.redeem' BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END`).run()
  try {
    expect((await redeem(holder.cookie, input)).status).toBe(500)
  } finally {
    await env.DB.prepare('DROP TRIGGER fail_redemption_audit').run()
  }
  await assertLedger(0, 0, 0)
  const results = await Promise.all([redeem(holder.cookie, input), redeem(holder.cookie, input)])
  expect(results.map(({ status }) => status).sort()).toEqual([200, 201])
  const receipts = await Promise.all(results.map(response => response.json<Receipt>()))
  expect(receipts[0].redemptionId).toBe(receipts[1].redemptionId)
  expect(receipts[0].instance).toEqual(receipts[1].instance)
  await errorCode(await redeem(holder.cookie, request(code)), 409, 'CODE_USER_LIMIT')
  const another = await account(2)
  await env.DB.prepare('UPDATE redeem_codes SET valid_until=? WHERE id=?').bind(Date.now() - 1, id).run()
  await errorCode(await redeem(another.cookie, request(code)), 422, 'CODE_INVALID')
  expect((await redeem(holder.cookie, input)).status).toBe(200)
  await assertLedger(1, 1, 1)
})

it('caps code generation and account-level attempts without echoing input', async () => {
  const { admin, plan, issue } = await fixture()
  const { codes: [{ code }] } = await issue({ quantity: planRedeemLimits.quantity })
  const input = { planId: plan.id, quantity: 1 }
  expect((await call(codesPath, admin, { ...input, quantity: planRedeemLimits.quantity + 1 })).status).toBe(422)
  for (let index = 1; index < planRedeemLimits.generation; index += 1) await issue({ quantity: 1 })
  await errorCode(await call(codesPath, admin, input), 429, 'REDEMPTION_RATE_LIMITED')
  const holder = await account(1)
  const malformed = await call(redeemPath, holder.cookie, { [code]: true })
  expect(malformed.status).toBe(422)
  expect(await malformed.text()).not.toContain(code)
  for (let index = 0; index < planRedeemLimits.user; index += 1) {
    await errorCode(await redeem(holder.cookie, request('wrong')), 422, 'CODE_INVALID')
  }
  await errorCode(await redeem(holder.cookie, request(code)), 429, 'REDEMPTION_RATE_LIMITED')
  await assertLedger(0, 0, 0)
})

it.skipIf(import.meta.env.VITE_SUB_V2_P4_BENCH !== '1')('measures maximum redemption batch write cost', async () => {
  const { issue } = await fixture()
  let rowsWritten = 0
  let rowsRead = 0
  let statements = 0
  let calls = 0
  const db = new Proxy(env.DB, {
    get(target, property) {
      if (property === 'batch') return async (queries: D1PreparedStatement[]) => {
        const results = await target.batch(queries)
        calls++
        statements += queries.length
        rowsWritten += results.reduce((n, result) => n + result.meta.rows_written, 0)
        rowsRead += results.reduce((n, result) => n + result.meta.rows_read, 0)
        return results
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  bindings = { ...bindings, DB: db }
  const start = performance.now()
  const batch = await issue({ quantity: planRedeemLimits.quantity })
  expect(batch.codes).toHaveLength(planRedeemLimits.quantity)
  expect(new Set(batch.codes.map(({ code }) => code)).size).toBe(planRedeemLimits.quantity)
  console.info(JSON.stringify({
    event: 'p4_redemption_generation', quantity: planRedeemLimits.quantity, wallMs: Math.round(performance.now() - start),
    d1BatchSubrequests: calls, statements, rowsWritten, rowsRead,
  }))
})

it('creates independent instances for concurrent codes and replays the original receipt', async () => {
  const { issue, plan } = await fixture()
  const holder = await account(1)
  const { codes } = await issue()
  const initial = request(codes[0].code)
  const first = await redeem(holder.cookie, initial)
  expect(first.status).toBe(201)
  const original = await first.json<Receipt>()
  const inputs = codes.slice(1).map(({ code }) => request(code))
  const responses = await Promise.all([...inputs, inputs[0]].map(input => redeem(holder.cookie, input)))
  expect(responses.map(response => response.status).sort()).toEqual([200, 201, 201])
  const receipts = await Promise.all(responses.map(response => response.json<Receipt>()))
  expect(receipts[0].redemptionId).toBe(receipts[2].redemptionId)
  expect(await (await redeem(holder.cookie, initial)).json()).toEqual({ ...original, replayed: true })
  const ledger = await env.DB.prepare(`SELECT i.id, i.plan_id, i.expires_at, r.redeemed_at
    FROM redemptions r JOIN user_plans i ON i.id=r.user_plan_id WHERE r.user_id=?`)
    .bind(holder.id).all<{ id: string; plan_id: string; redeemed_at: string; expires_at: number }>()
  expect(new Set(ledger.results.map(({ id }) => id))).toEqual(new Set([original, ...receipts].map(({ instance }) => instance.id)))
  for (const record of ledger.results) {
    expect(record.plan_id).toBe(plan.id)
    expect(record.expires_at).toBe(Date.parse(record.redeemed_at) + monthSeconds * 1000)
  }
  await assertLedger(3, 3, 3)
})

it('rolls back the losing claim and preserves an administrator-paused instance across a new redemption', async () => {
  const { admin, issue } = await fixture()
  const users = [await account(1), await account(2)]
  const { codes } = await issue()
  const results = await Promise.all(users.map(holder => redeem(holder.cookie, request(codes[0].code))))
  expect(results.map(response => response.status).sort()).toEqual([201, 409])
  const winnerIndex = results.findIndex(response => response.ok)
  const winner = users[winnerIndex]
  const loser = users[1 - winnerIndex]
  const receipt = await results[winnerIndex].json<Receipt>()
  expect(await env.DB.prepare('SELECT count(*) AS total FROM user_plans WHERE user_id=?')
    .bind(loser.id).first<number>('total')).toBe(0)
  expect((await call(`/api/admin/user-plans/${receipt.instance.id}/pause`, admin, {})).status).toBe(200)
  const next = await redeem(winner.cookie, request(codes[1].code))
  expect(next.status).toBe(201)
  expect((await next.json<Receipt>()).instance.id).not.toBe(receipt.instance.id)
  expect(await env.DB.prepare('SELECT status FROM user_plans WHERE id=?')
    .bind(receipt.instance.id).first<string>('status')).toBe('paused')
  await assertLedger(2, 2, 2)
})
