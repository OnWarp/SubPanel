import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import sessionRevocationsUpSql from '../../../migrations/0068_session_revocations.sql?raw'
import sessionRevocationsDownSql from '../../../migrations/down/0068_session_revocations.down.sql?raw'
import { sendEmailVerificationCode, sendMail, setEmailVerificationDeliverer } from '../../../worker/accounts/email'
import { shellContentSecurityPolicy } from '../../../worker/platform/http'
import { getOrCreateCryptoMaterial, signHmac, toBase64Url } from '../../../worker/platform/crypto'
import { ACCOUNTS_D1_READY_KEY, deleteSettings, markModuleReady } from '../../../worker/db/module-switch'
import { applyMigrations, listTables, splitSqlStatements } from './d1'
import {
  ADMIN_PASSWORD,
  jsonRequest,
  login,
  resetData,
  setupAdmin,
  TEST_ORIGIN,
  withCookie,
} from './helpers'

const fetchApi = (path: string, init: RequestInit = {}) => exports.default.fetch(`${TEST_ORIGIN}${path}`, init)

beforeEach(async () => {
  await applyMigrations()
  await resetData()
  await deleteSettings(env.DB, [ACCOUNTS_D1_READY_KEY])
  await setupAdmin()
})

afterEach(() => {
  vi.restoreAllMocks()
  setEmailVerificationDeliverer(null)
})

describe('F13: single-device logout revokes the session server-side', () => {
  it('kills only the logged-out cookie while the other device stays signed in', async () => {
    const firstCookie = await login()
    const secondCookie = await login()
    expect((await fetchApi('/api/account', withCookie(firstCookie))).status).toBe(200)
    expect((await fetchApi('/api/account', withCookie(secondCookie))).status).toBe(200)

    const logout = await fetchApi('/api/account/logout', withCookie(firstCookie, jsonRequest({})))
    expect(logout.status).toBe(200)
    expect(logout.headers.get('set-cookie')).toContain('Max-Age=0')

    // The same (possibly copied) cookie is now dead server-side.
    expect((await fetchApi('/api/account', withCookie(firstCookie))).status).toBe(401)
    // The other device is untouched.
    expect((await fetchApi('/api/account', withCookie(secondCookie))).status).toBe(200)

    const revoked = await env.DB
      .prepare('SELECT user_id FROM revoked_sessions')
      .all<{ user_id: string }>()
    expect(revoked.results).toEqual([{ user_id: 'usr_1' }])
  })

  it('keeps the account-level version as the global revocation boundary (logout-all)', async () => {
    await markModuleReady(env.DB, ACCOUNTS_D1_READY_KEY, '1970-01-01T00:00:00.000Z')
    const firstCookie = await login()
    const secondCookie = await login()
    const logoutFirst = await fetchApi('/api/account/logout', withCookie(firstCookie, jsonRequest({})))
    expect(logoutFirst.status).toBe(200)
    const logoutAll = await fetchApi('/api/account/logout-all', withCookie(secondCookie, jsonRequest({})))
    expect(logoutAll.status).toBe(200)
    expect((await fetchApi('/api/account', withCookie(firstCookie))).status).toBe(401)
    expect((await fetchApi('/api/account', withCookie(secondCookie))).status).toBe(401)
  })

  it('retires pre-F13 tokens without a session id (low-residual batch)', async () => {
    const material = await getOrCreateCryptoMaterial(env.DATA)
    const nowSeconds = Math.floor(Date.now() / 1_000)
    const payload = {
      version: 1,
      subject: 'usr_1',
      role: 'admin',
      sessionVersion: 0,
      issuedAt: nowSeconds,
      expiresAt: nowSeconds + 3600,
    }
    const encoded = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)))
    const legacyCookie = `subpanel_session=${encoded}.${await signHmac(encoded, material.sessionKey)}`
    // Old cookies carry no sid: after this deploy they fail schema validation
    // and are rejected, so every pre-deploy session must log in again.
    expect((await fetchApi('/api/account', withCookie(legacyCookie))).status).toBe(401)
  })

  it('ships a rollbackable migration for the revocation table', async () => {
    expect(await listTables()).toContain('revoked_sessions')
    await env.DB.batch(splitSqlStatements(sessionRevocationsDownSql).map(query => env.DB.prepare(query)))
    expect(await listTables()).not.toContain('revoked_sessions')
    await env.DB.batch(splitSqlStatements(sessionRevocationsUpSql).map(query => env.DB.prepare(query)))
    expect(await listTables()).toContain('revoked_sessions')
  })
})

describe('F14: shell CSP is strict in production and hash-scoped in dev', () => {
  const browserHeaders = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' }

  // F14 is about script-src; style-src 'unsafe-inline' is part of the
  // pre-existing base policy and out of scope here.
  const scriptSrc = (csp: string): string => {
    const directive = csp.split(';').map(part => part.trim()).find(part => part.startsWith('script-src'))
    expect(directive).toBeDefined()
    return directive!
  }

  it('serves the SPA shell with a strict CSP (no unsafe-inline scripts) when the document has no inline script', async () => {
    const response = await fetchApi('/login', { headers: browserHeaders })
    expect(response.status).toBe(200)
    const csp = response.headers.get('content-security-policy') ?? ''
    expect(scriptSrc(csp)).toBe("script-src 'self'")
  })

  it('returns the strict base policy for a production-style document', async () => {
    const csp = await shellContentSecurityPolicy('<!doctype html><html><body><div id="root"></div></body></html>')
    expect(scriptSrc(csp)).toBe("script-src 'self'")
  })

  it('allows only the exact Vite dev preamble by hash for a dev shell', async () => {
    const preamble = 'console.log("injectIntoGlobalHook dev preamble")'
    const devHtml = `<!doctype html><html><head><script type="module">${preamble}</script></head><body></body></html>`
    const csp = await shellContentSecurityPolicy(devHtml)
    expect(scriptSrc(csp)).not.toContain('unsafe-inline')
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(preamble)))
    let binary = ''
    for (const byte of digest) binary += String.fromCharCode(byte)
    expect(csp).toContain(`script-src 'self' 'sha256-${btoa(binary)}'`)
    // A different inline script is not covered by the hash.
    const other = await shellContentSecurityPolicy(devHtml.replace(preamble, 'alert(1) injectIntoGlobalHook'))
    expect(other).not.toBe(csp)
  })
})

describe('F15: delivery failure logs carry event code, provider and a correlation id only', () => {
  it('never logs the recipient address or provider error text for a failed verification code', async () => {
    const warnings: string[] = []
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(' '))
    })

    await sendEmailVerificationCode({ to: 'secret-recipient@example.com', code: '123456', purpose: 'register' })

    const joined = warnings.join('\n')
    expect(joined).not.toContain('secret-recipient@example.com')
    const parsed = warnings
      .map(line => { try { return JSON.parse(line) as Record<string, unknown> } catch { return null } })
      .filter((entry): entry is Record<string, unknown> => entry !== null)
    const failed = parsed.find(entry => entry.event === 'verification_code_delivery_failed')
    expect(failed).toBeDefined()
    expect(failed?.provider).toBeNull()
    expect(String(failed?.correlationId)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    // The internal error classification stays out of the log as well.
    expect(joined).not.toContain('邮件服务未配置')
  })

  it('tags sendMail failure logs with the supplied correlation id, not the recipient', async () => {
    const warnings: string[] = []
    vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(' '))
    })

    await sendMail(
      { to: 'hidden@example.com', subject: 's', text: 't', html: '<p>t</p>' },
      undefined,
      'corr-0001',
    )

    const joined = warnings.join('\n')
    expect(joined).not.toContain('hidden@example.com')
    const parsed = warnings
      .map(line => { try { return JSON.parse(line) as Record<string, unknown> } catch { return null } })
      .filter((entry): entry is Record<string, unknown> => entry !== null)
    expect(parsed.some(entry => entry.event === 'mail_provider_unavailable' && entry.correlationId === 'corr-0001')).toBe(true)
  })
})
