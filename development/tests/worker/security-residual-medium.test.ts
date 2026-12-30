import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchThroughGateway } from '../../../worker/catalog/gateway.js'
import { createProxyEgressFetcher, type EgressSocket } from '../../../worker/catalog/proxy-egress.js'
import { limitPlanRedeem } from '../../../worker/plans/redeem-limits.js'
import { consumeSensitiveDelivery } from '../../../worker/plans/admin-runtime.js'
import { encryptText, getOrCreateCryptoMaterial } from '../../../worker/platform/crypto.js'
import { LOGIN_ACCOUNT_SOURCE_LIMIT, refundWindowHit, reserveLoginHit } from '../../../worker/accounts/rate-limit.js'
import { putRegistrationMode } from '../../../worker/db/settings-repository.js'
import { applyD1Migrations } from 'cloudflare:test'
import mcpMigration from '../../../migrations/0050_mcp_admin.sql?raw'
import tasksMigration from '../../../migrations/0052_plan_mcp_tasks.sql?raw'
import { splitSqlStatements } from './d1'
import {
  codeForEmail,
  createFixtureAccount,
  installCodeCapture,
  jsonRequest,
  login,
  setupContractedPlansAdmin,
  TEST_ORIGIN,
  uninstallCodeCapture,
  withCookie,
} from './helpers'

const fetchApi = (path: string, init: RequestInit = {}) => exports.default.fetch(`${TEST_ORIGIN}${path}`, init)
const loginAs = (identifier: string, password: string, ip?: string) => fetchApi('/api/login', jsonRequest(
  { identifier, password },
  ip ? { headers: { 'cf-connecting-ip': ip } } : {},
))
const rateCount = async (bucket: string, subject: string) => {
  const row = await env.DB.prepare('SELECT SUM(count) AS total FROM rate_limits WHERE bucket = ? AND subject = ?')
    .bind(bucket, subject).first<{ total: number | null }>()
  return Number(row?.total ?? 0)
}

beforeEach(async () => {
  installCodeCapture()
  await setupContractedPlansAdmin()
  await applyD1Migrations(env.DB, [
    { name: '0050_mcp_admin.sql', queries: splitSqlStatements(mcpMigration) },
    { name: '0052_plan_mcp_tasks.sql', queries: splitSqlStatements(tasksMigration) },
  ])
})

afterEach(() => uninstallCodeCapture())

describe('N03 login pair quota', () => {
  it('limits one source per account but does not lock the account across sources', async () => {
    // 10 wrong attempts from source A exhaust the (account, source) pair.
    for (let index = 0; index < 10; index += 1) {
      expect((await loginAs('admin', 'wrong password', '10.0.0.1')).status).toBe(401)
    }
    // The 11th attempt from the same source is refused before the password check.
    expect((await loginAs('admin', 'wrong password', '10.0.0.1')).status).toBe(429)
    // Even the CORRECT password from that source stays refused: per-source
    // strength is unchanged (10 guesses per account per window).
    expect((await loginAs('admin', 'correct horse battery staple', '10.0.0.1')).status).toBe(429)
    // A different source can still log in with the correct password: the
    // leaked identifier alone no longer hard-locks the account.
    expect((await loginAs('admin', 'correct horse battery staple', '10.0.0.2')).status).toBe(200)
  })

  it('does not charge the account pair when the source is already exhausted', async () => {
    // Burn the source bucket (30 per window) from one address.
    for (let index = 0; index < 30; index += 1) {
      await loginAs('admin', 'wrong password', '10.9.9.9')
    }
    expect((await loginAs('admin', 'wrong password', '10.9.9.9')).status).toBe(429)
    // Every pair reservation from that source beyond the pair cap was refused;
    // the account is still reachable from a fresh source.
    expect((await loginAs('admin', 'correct horse battery staple', '10.9.9.8')).status).toBe(200)
  })
})

describe('N03 verification code lock keeps a resend path', () => {
  it('locks after five wrong attempts but a fresh code still registers', async () => {
    await putRegistrationMode(env.DB, 'open')
    const email = 'lockresend@example.com'
    expect((await fetchApi('/api/register/send-code', jsonRequest({ email }))).status).toBe(200)
    const code = codeForEmail(email)
    for (let index = 0; index < 5; index += 1) {
      expect((await fetchApi('/api/register', jsonRequest({ username: 'locker', password: 'locker password 123', email, code: '000000' }))).status).toBe(401)
    }
    // Locked: even the correct code is refused now.
    expect((await fetchApi('/api/register', jsonRequest({ username: 'locker', password: 'locker password 123', email, code }))).status).toBe(429)
    // The legitimate recipient can still get a fresh code (locked rows are
    // superseded on resend) and register with it.
    expect((await fetchApi('/api/register/send-code', jsonRequest({ email }))).status).toBe(200)
    expect((await fetchApi('/api/register', jsonRequest({ username: 'locker', password: 'locker password 123', email, code: codeForEmail(email) }))).status).toBe(201)
  })
})

describe('N04 email binding re-authentication and atomic confirm', () => {
  it('requires the current password on bind and confirm, and consumes the code atomically', async () => {
    await createFixtureAccount('binder', 'binder correct password')
    const cookie = await login('binder', 'binder correct password')
    const email = 'binder@example.com'

    // Schema: currentPassword is required.
    expect((await fetchApi('/api/account/email/bind', jsonRequest({ email }, withCookie(cookie)))).status).toBe(422)
    // Wrong password: refused, no code issued.
    expect((await fetchApi('/api/account/email/bind', jsonRequest({ email, currentPassword: 'nope nope nope' }, withCookie(cookie)))).status).toBe(401)
    // Correct password: code issued.
    expect((await fetchApi('/api/account/email/bind', jsonRequest({ email, currentPassword: 'binder correct password' }, withCookie(cookie)))).status).toBe(200)

    // Confirm without password: refused, code NOT consumed.
    expect((await fetchApi('/api/account/email/bind/confirm', jsonRequest({ code: codeForEmail(email) }, withCookie(cookie)))).status).toBe(422)
    expect((await fetchApi('/api/account/email/bind/confirm', jsonRequest({ code: codeForEmail(email), currentPassword: 'nope nope nope' }, withCookie(cookie)))).status).toBe(401)
    const pending = await env.DB.prepare('SELECT consumed_at FROM email_verifications WHERE email_normalized = ?').bind(email).first<{ consumed_at: string | null }>()
    expect(pending?.consumed_at).toBeNull()

    // Confirm with password + code: bound and verified atomically.
    const confirmed = await fetchApi('/api/account/email/bind/confirm', jsonRequest({ code: codeForEmail(email), currentPassword: 'binder correct password' }, withCookie(cookie)))
    expect(confirmed.status).toBe(200)
    const user = await env.DB.prepare("SELECT email, email_verified_at FROM users WHERE username = 'binder'").first<{ email: string; email_verified_at: string }>()
    expect(user?.email).toBe(email)
    expect(user?.email_verified_at).toBeTruthy()
    const consumed = await env.DB.prepare('SELECT consumed_at FROM email_verifications WHERE email_normalized = ?').bind(email).first<{ consumed_at: string | null }>()
    expect(consumed?.consumed_at).not.toBeNull()
    // A second confirm cannot replay.
    expect((await fetchApi('/api/account/email/bind/confirm', jsonRequest({ code: codeForEmail(email), currentPassword: 'binder correct password' }, withCookie(cookie)))).status).toBe(409)
  })
})

describe('N06 delivery claim is POST-only', () => {
  it('GET does not consume a sensitive delivery', async () => {
    const cookie = await login()
    await env.DB.prepare(`INSERT INTO mcp_grants(id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
      SELECT 'g1', id, session_version, 'c', 'http://127.0.0.1:49158/mcp', '[]', '{"users":"all"}', ?, ? FROM users WHERE role='admin'`)
      .bind(Date.now() + 600_000, Date.now()).run()
    const material = await getOrCreateCryptoMaterial(env.DATA)
    const payload = JSON.stringify({ encrypted: await encryptText(JSON.stringify({ codes: [{ code: 'SECRET-CODE' }] }), material.encryptionKey) })
    await env.DB.prepare(`INSERT INTO mcp_sensitive_deliveries (id, grant_id, action_id, payload, expires_at, created_at)
      VALUES ('dl_post_only', 'g1', 'redeem_codes_create', ?, ?, ?)`)
      .bind(payload, Date.now() + 600_000, Date.now()).run()
    const getResponse = await fetchApi('/api/admin/plan-deliveries/dl_post_only', withCookie(cookie))
    expect(getResponse.status).not.toBe(200)
    const row = await env.DB.prepare('SELECT consumed_at, payload FROM mcp_sensitive_deliveries WHERE id=?').bind('dl_post_only').first<{ consumed_at: number | null; payload: string }>()
    expect(row?.consumed_at).toBeNull()
    expect(row?.payload).toBe(payload)
    const postResponse = await fetchApi('/api/admin/plan-deliveries/dl_post_only', withCookie(cookie, { method: 'POST', headers: { origin: TEST_ORIGIN } }))
    expect(postResponse.status).toBe(200)
    expect(JSON.stringify(await postResponse.json())).toContain('SECRET-CODE')
  })
})

describe('N07 redeem global quota', () => {
  it('a user-limited request is rejected without consuming the global bucket', async () => {
    const db = env.DB
    for (let index = 0; index < 30; index += 1) await limitPlanRedeem(db, 'usr_1', '1.2.3.4', 0)
    const globalBefore = await rateCount('plan_redeem_attempt', 'global')
    expect(globalBefore).toBe(30)
    await expect(limitPlanRedeem(db, 'usr_1', '1.2.3.4', 0)).rejects.toMatchObject({ status: 429 })
    // The rejected request refunded its user reservation and never touched the
    // global bucket.
    expect(await rateCount('plan_redeem_attempt', 'global')).toBe(30)
    // Another user can still redeem.
    await limitPlanRedeem(db, 'usr_2', '1.2.3.4', 0)
    expect(await rateCount('plan_redeem_attempt', 'global')).toBe(31)
  })
})

describe('F04 egress pinning', () => {
  it('pins the direct gateway fetch to a DoH-verified address via resolveOverride', async () => {
    const host = 'pin.example'
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input))
      if (url.hostname === 'cloudflare-dns.com') {
        return Response.json({ Status: 0, Answer: [{ name: host, type: 1, data: '8.8.4.4' }] })
      }
      return new Response('ok')
    })
    const response = await fetchThroughGateway(new Request(`https://${host}/feed`), fetcher)
    expect(await response.text()).toBe('ok')
    const upstreamCall = fetcher.mock.calls.at(-1)!
    expect(String(upstreamCall[0])).toBe(`https://${host}/feed`)
    expect((upstreamCall[1] as { cf?: { resolveOverride?: string } }).cf?.resolveOverride).toBe('8.8.4.4')
  })

  it('pins the SOCKS5 tunnel target to the verified IPv4 address', async () => {
    const targetHost = 'socks-target.example'
    const dnsFetcher = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input))
      if (url.hostname === 'cloudflare-dns.com') {
        const name = url.searchParams.get('name')!
        const type = url.searchParams.get('type')!
        if (name === targetHost && type === 'A') return Response.json({ Status: 0, Answer: [{ name: targetHost, type: 1, data: '93.184.216.34' }] })
        if (name === 'proxy.example.com' && type === 'A') return Response.json({ Status: 0, Answer: [{ name: 'proxy.example.com', type: 1, data: '93.184.216.35' }] })
        return Response.json({ Status: 0, Answer: [] })
      }
      throw new Error('unexpected fetch')
    })
    const written: Uint8Array[] = []
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const readable = new ReadableStream<Uint8Array>({ start(c) { controller = c } })
    const socket: EgressSocket = {
      readable,
      writable: new WritableStream<Uint8Array>({
        write(chunk) {
          written.push(chunk)
          const size = written.reduce((total, part) => total + part.byteLength, 0)
          if (size === 3) controller.enqueue(new Uint8Array([0x05, 0x00]))
          else if (size > 3) controller.enqueue(new Uint8Array([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
        },
      }),
      closed: Promise.resolve(),
      close: async () => {},
    }
    const node = { server: 'proxy.example.com', port: 1080, protocol: 'socks5', enabled: true, credentials: {} } as never
    const fetcher = createProxyEgressFetcher(node, {
      fetcher: dnsFetcher,
      connect: () => socket,
      timeoutMs: 200,
    })
    // The target only needs to reach the SOCKS5 request; any later failure is
    // fine, the request bytes are what matters here.
    await fetcher.fetch(new Request(`http://${targetHost}/feed`))
    const size = written.reduce((total, part) => total + part.byteLength, 0)
    const all = new Uint8Array(size)
    let offset = 0
    for (const part of written) { all.set(part, offset); offset += part.byteLength }
    // greeting (3 bytes) then the SOCKS5 request: ATYP IPv4 + verified address + port 80
    const request = all.subarray(3, 13)
    expect([...request]).toEqual([0x05, 0x01, 0x00, 0x01, 93, 184, 216, 34, 0x00, 0x50])
  })
})

describe('F07 cooldown refusal does not consume quota', () => {
  it('a CODE_TOO_SOON resend leaves the source and global buckets untouched', async () => {
    await putRegistrationMode(env.DB, 'open')
    const email = 'cooldown@example.com'
    expect((await fetchApi('/api/register/send-code', jsonRequest({ email }, { headers: { 'cf-connecting-ip': '7.7.7.7' } }))).status).toBe(200)
    expect((await fetchApi('/api/register/send-code', jsonRequest({ email }, { headers: { 'cf-connecting-ip': '7.7.7.7' } }))).status).toBe(429)
    expect(await rateCount('register_send_source', '7.7.7.7')).toBe(1)
    expect(await rateCount('register_send_global', 'global')).toBe(1)
    expect(await rateCount('register_send', email)).toBe(1)
  })
})

describe('F08 sensitive delivery read path', () => {
  it('rejects a legacy plaintext payload fail-closed', async () => {
    await env.DB.prepare(`INSERT INTO mcp_grants(id,admin_id,session_version,client_id,resource,permissions,resource_scope,expires_at,created_at)
      SELECT 'g2', id, session_version, 'c', 'http://127.0.0.1:49158/mcp', '[]', '{"users":"all"}', ?, ? FROM users WHERE role='admin'`)
      .bind(Date.now() + 600_000, Date.now()).run()
    await env.DB.prepare(`INSERT INTO mcp_sensitive_deliveries (id, grant_id, action_id, payload, expires_at, created_at)
      VALUES ('dl_legacy', 'g2', 'redeem_codes_create', ?, ?, ?)`)
      .bind(JSON.stringify([{ code: 'LEGACY-PLAINTEXT' }]), Date.now() + 600_000, Date.now()).run()
    await expect(consumeSensitiveDelivery(env.DB, 'dl_legacy', 'usr_1', env.DATA)).rejects.toMatchObject({ status: 409 })
    const row = await env.DB.prepare('SELECT consumed_at FROM mcp_sensitive_deliveries WHERE id=?').bind('dl_legacy').first<{ consumed_at: number | null }>()
    expect(row?.consumed_at).toBeNull()
  })
})

describe('F10 login limiter during cutover', () => {
  it('reserves the remaining quota atomically and refunds only D1 hits', async () => {
    const rule = LOGIN_ACCOUNT_SOURCE_LIMIT
    const subject = 'test-subject'
    const key = `rl:login:v1:${rule.bucket}:${subject}`
    const start = 1800
    const legacy = JSON.stringify({ start, count: 9 })
    await env.DATA.put(key, legacy)
    const reserve = () => reserveLoginHit(env, rule, subject, start)
    const results = await Promise.all([reserve(), reserve(), reserve()])
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await rateCount(rule.bucket, subject)).toBe(1)
    await refundWindowHit(env.DB, rule.bucket, subject, start)
    expect(await reserve()).toBe(true)
    expect(await reserve()).toBe(false)
    expect(await env.DATA.get(key)).toBe(legacy)
    expect(await reserveLoginHit(env, rule, subject, start + rule.windowSeconds)).toBe(true)
    await env.DATA.delete(key)
  })
})
