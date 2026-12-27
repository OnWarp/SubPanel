import { env, exports } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { PASSWORD_ITERATIONS } from '../../../worker/accounts/password'
import { readAccounts } from '../../../worker/accounts/repository'
import { getOrCreateCryptoMaterial, randomToken } from '../../../worker/platform/crypto'
import { ACCOUNTS_D1_READY_KEY, markModuleReady } from '../../../worker/db/module-switch'
import { applyMigrations, emptyDatabase } from './d1'
import { jsonRequest, resetData, TEST_ORIGIN } from './helpers'

beforeEach(async () => {
  await resetData()
  await emptyDatabase(env.DB)
})

const setup = (setupSecret: string, username = 'admin') => exports.default.fetch(
  `${TEST_ORIGIN}/api/setup`,
  jsonRequest({ username, password: 'correct horse battery staple', setupSecret }),
)

describe('administrator setup', () => {
  it('uses a PBKDF2 iteration count supported by Cloudflare Workers', () => {
    expect(PASSWORD_ITERATIONS).toBeLessThanOrEqual(100_000)
  })

  it('reports an uninitialized service', async () => {
    const response = await exports.default.fetch(`${TEST_ORIGIN}/api/bootstrap`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ initialized: false, user: null })
  })

  it('rejects wrong secrets of either length with the same public error', async () => {
    await applyMigrations()
    env.BOOTSTRAP_SECRET = randomToken()
    for (const secret of [randomToken(), 'short']) {
      const response = await setup(secret)
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({ error: { code: 'SETUP_FORBIDDEN', message: '初始化密钥无效' } })
    }
    expect(await env.DB.prepare('SELECT count(*) FROM users').first('count(*)')).toBe(0)
  })

  it('rejects setup when the initialization marker already exists', async () => {
    await applyMigrations()
    await markModuleReady(env.DB, ACCOUNTS_D1_READY_KEY)
    env.BOOTSTRAP_SECRET = randomToken()
    const response = await setup(env.BOOTSTRAP_SECRET)
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: { code: 'ALREADY_INITIALIZED' } })
  })

  it('exposes only the mail configuration boolean on the signed-out bootstrap response', async () => {
    await applyMigrations()
    await getOrCreateCryptoMaterial(env.DATA)
    env.BOOTSTRAP_SECRET = randomToken()
    expect((await setup(env.BOOTSTRAP_SECRET)).status).toBe(201)

    const bootstrap = () => exports.default.fetch(`${TEST_ORIGIN}/api/bootstrap`)
    expect(await (await bootstrap()).json()).toEqual({ initialized: true, user: null, mailConfigured: false })
    const bindings = env as unknown as Record<string, unknown>
    bindings.RESEND_API_KEY = 're_fixture_only'
    bindings.MAIL_FROM = 'noreply@example.com'
    try {
      expect(await (await bootstrap()).json()).toEqual({ initialized: true, user: null, mailConfigured: true })
    } finally {
      delete bindings.RESEND_API_KEY
      delete bindings.MAIL_FROM
    }
  })

  it('creates one administrator across concurrent requests and refuses subsequent setup', async () => {
    await applyMigrations()
    await getOrCreateCryptoMaterial(env.DATA)
    env.BOOTSTRAP_SECRET = randomToken()
    const responses = await Promise.all([setup(env.BOOTSTRAP_SECRET), setup(env.BOOTSTRAP_SECRET, 'other')])
    expect(responses.map(response => response.status).sort()).toEqual([201, 409])
    const repeated = await setup(env.BOOTSTRAP_SECRET, 'third')
    expect(repeated.status).toBe(409)
    expect(await repeated.json()).toMatchObject({ error: { code: 'ALREADY_INITIALIZED' } })
    const accounts = await readAccounts(env)
    expect(accounts.users).toHaveLength(1)
    expect(accounts.users[0].password.iterations).toBe(PASSWORD_ITERATIONS)
  })
})
