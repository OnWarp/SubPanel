import { createExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import migration from '../../../migrations/0081_provider_accounts.sql?raw'
import poolMigration from '../../../migrations/0082_provider_pools.sql?raw'
import { app } from '../../../worker/app.js'
import { emptyDatabase, splitSqlStatements } from './d1.js'
import { createFixtureAccount, enableD1Modules, jsonRequest, login, resetData, setupAdmin, TEST_ORIGIN, withCookie } from './helpers.js'

const root = '/api/admin/provider-accounts'
const fakeKey = `akp_${'a'.repeat(64)}`
let cookie: string

function request(path = '', method = 'GET', body?: unknown, authenticated = true) {
  const init = body === undefined ? { method, headers: { origin: TEST_ORIGIN } } : jsonRequest(body, { method })
  return app.fetch(new Request(TEST_ORIGIN + root + path, authenticated ? withCookie(cookie, init) : init), env, createExecutionContext())
}

async function createAccount() {
  const response = await request('', 'POST', { name: 'Mitce 测试账户', apiKey: fakeKey })
  expect(response.status).toBe(201)
  return (await response.json<{ account: { id: string } }>()).account
}

beforeEach(async () => {
  await resetData()
  await emptyDatabase()
  await enableD1Modules()
  await env.DB.batch([migration, ...splitSqlStatements(poolMigration)].map(sql => env.DB.prepare(sql)))
  await setupAdmin()
  cookie = await login()
})

afterEach(() => vi.restoreAllMocks())

it('protects every route and validates, encrypts, masks, updates and deletes an account', async () => {
  for (const [path, method] of [['', 'GET'], ['', 'POST'], ['/id', 'PATCH'], ['/id', 'DELETE'], ['/id/test', 'POST'], ['/id/catalog', 'GET']]) {
    expect((await request(path, method, undefined, false)).status).toBe(401)
  }
  const userPassword = 'fixture user password'
  await createFixtureAccount('provider-reader', userPassword)
  const userCookie = await login('provider-reader', userPassword)
  const forbidden = await app.fetch(new Request(TEST_ORIGIN + root, withCookie(userCookie)), env, createExecutionContext())
  expect(forbidden.status).toBe(403)

  const invalid = await request('', 'POST', { name: '示例', apiKey: 'invalid' })
  expect(invalid.status).toBe(400)
  expect(await invalid.text()).not.toContain('"invalid"')

  const { id } = await createAccount()
  const list = await request()
  expect(await list.clone().text()).not.toContain(fakeKey)
  expect(await list.json()).toMatchObject({ accounts: [{ id, apiKeyConfigured: true, apiKeyMasked: '••••aaaa', status: 'untested' }] })
  const stored = await env.DB.prepare('SELECT api_key_encrypted FROM provider_accounts WHERE id = ?').bind(id).first<string>('api_key_encrypted')
  expect(stored).not.toContain(fakeKey)
  expect(JSON.parse(stored!)).toMatchObject({ algorithm: 'AES-GCM', ciphertext: expect.any(String) })

  const renamed = await request(`/${id}`, 'PATCH', { name: '已改名' })
  expect(await renamed.json()).toMatchObject({ account: { name: '已改名', apiKeyMasked: '••••aaaa' } })
  const deleted = await request(`/${id}`, 'DELETE')
  expect(deleted.status).toBe(200)
  expect(await (await request()).json()).toEqual({ accounts: [] })
  expect((await request(`/${id}/test`, 'POST')).status).toBe(404)
  const audits = await env.DB.prepare("SELECT detail FROM audit_logs WHERE target_id = ? AND target_type = 'provider-accounts'").bind(id).all()
  expect(audits.results).toHaveLength(3)
  expect(JSON.stringify(audits.results)).not.toContain(fakeKey)
})

it('stores only the summary and a safe error when testing the connection', async () => {
  const { id } = await createAccount()
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    expect(new Headers(init?.headers).get('authorization') === `Bearer ${fakeKey}`).toBe(true)
    return String(input).endsWith('/dashboard')
      ? Response.json({ user: { email: 'upstream@example.test' }, workspaces: [{}, {}] })
      : Response.json({ balance: 1234000 })
  })
  const tested = await request(`/${id}/test`, 'POST')
  expect(await tested.clone().text()).not.toContain('upstream@example.test')
  expect(await tested.json()).toMatchObject({ account: { status: 'connected', balanceMicroUsd: 1234000, workspaceCount: 2, lastTestedAt: expect.any(String) } })
  expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname).sort()).toEqual(['/api/v1/billing/overview', '/api/v1/dashboard'])

  fetcher.mockImplementation(async () => new Response(fakeKey, { status: 401 }))
  const rejected = await request(`/${id}/test`, 'POST')
  expect(rejected.status).toBe(422)
  expect(await rejected.clone().text()).not.toContain(fakeKey)
  expect(await rejected.json()).toMatchObject({ error: { code: 'MITCE_UNAUTHORIZED', message: expect.stringContaining('金钥') } })
  expect(await (await request()).json()).toMatchObject({ accounts: [{ status: 'failed', balanceMicroUsd: null, workspaceCount: null }] })

  const rotated = await request(`/${id}`, 'PATCH', { apiKey: `akp_${'b'.repeat(64)}` })
  expect(await rotated.json()).toMatchObject({ account: { status: 'untested', lastTestedAt: null, lastTestMessage: null, apiKeyMasked: '••••bbbb' } })
})

it('reads catalog, protocols, speeds, rates and workspaces through GET only', async () => {
  const { id } = await createAccount()
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    expect(init?.method).toBe('GET')
    const url = new URL(String(input))
    return Response.json({ path: url.pathname, regionIds: url.searchParams.getAll('regionId') })
  })

  for (const path of ['/catalog', '/catalog/countries/JP', '/catalog/protocols?regionId=one&regionId=two',
    '/catalog/speed-options?regionId=one', '/payg-rate', '/workspaces']) {
    const response = await request(`/${id}${path}`)
    expect(response.status).toBe(200)
    const upstreamPath = path === '/payg-rate' ? '/billing/traffic-plans/payg-rate' : path.split('?')[0]
    expect(await response.json()).toEqual({ path: `/api/v1${upstreamPath}`, regionIds: new URL(path, TEST_ORIGIN).searchParams.getAll('regionId') })
  }
  expect((await request(`/${id}/catalog/protocols`)).status).toBe(400)
  expect(fetcher).toHaveBeenCalledTimes(6)
  fetcher.mockImplementation(async () => new Response(null, { status: 429 }))
  expect((await request(`/${id}/catalog`)).status).toBe(429)
})

it('reads traffic plans and subscription details from a workspace, with a true empty list', async () => {
  const { id } = await createAccount()
  const path = `/${id}/traffic-plans`
  expect((await request(path, 'GET', undefined, false)).status).toBe(401)
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    expect(init?.method).toBe('GET')
    return Response.json({ workspaces: [{ number: 'deleted', deleted: true }] })
  })
  expect(await (await request(path)).json()).toEqual({ plans: [], workspaces: [] })
  expect(fetcher).toHaveBeenCalledTimes(1)

  const snapshot = {
    plans: [{ number: 'tier', monthlyPrice: 500000, networkLimit: 0 }],
    workspaces: [{ number: 'workspace', name: '测试', subscriptionStatus: 'active', termEnd: 1800000000000 }],
  }
  fetcher.mockImplementationOnce(async () => Response.json({ workspaces: [{ number: 'workspace', deleted: false }] }))
    .mockImplementationOnce(async (input, init) => {
      expect(String(input)).toMatch(/\/workspaces\/workspace\/traffic-plan$/)
      expect(init?.method).toBe('GET')
      return Response.json({ ...snapshot, purchases: ['private'] })
    })
  expect(await (await request(path)).json()).toEqual(snapshot)
  fetcher.mockResolvedValue(new Response(null, { status: 403 }))
  expect(await (await request(path)).json()).toMatchObject({ error: { code: 'MITCE_FORBIDDEN' } })
})
