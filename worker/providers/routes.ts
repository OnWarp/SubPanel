import { Hono } from 'hono'
import { z } from 'zod'
import type { ProviderAccount } from '../../shared/provider-accounts.js'
import type { AppEnv } from '../app-env.js'
import { apiError } from '../platform/api-error.js'
import { decryptText, encryptText, readCryptoMaterial } from '../platform/crypto.js'
import { createMitceClient, MITCE_API_KEY_PATTERN, MitceApiError } from './mitce/client.js'

const accountFields = z.strictObject({
  name: z.string().trim().min(1).max(80),
  apiKey: z.string().trim().regex(MITCE_API_KEY_PATTERN),
})
const accountUpdate = accountFields.partial().refine(value => value.name !== undefined || value.apiKey !== undefined)
const regionIds = z.array(z.string().min(1).max(80)).min(1).max(20)

const publicColumns = `id, name, api_key_tail AS apiKeyTail, status, last_tested_at AS lastTestedAt,
  last_test_message AS lastTestMessage, balance_micro_usd AS balanceMicroUsd,
  workspace_count AS workspaceCount, created_at AS createdAt, auto_provision_enabled AS autoProvisionEnabled`

type AccountRow = Omit<ProviderAccount, 'apiKeyConfigured' | 'apiKeyMasked' | 'autoProvisionEnabled'> & { apiKeyTail: string; autoProvisionEnabled: number }

function publicAccount({ apiKeyTail, autoProvisionEnabled, ...account }: AccountRow): ProviderAccount {
  return { ...account, autoProvisionEnabled: autoProvisionEnabled === 1, apiKeyConfigured: true, apiKeyMasked: `••••${apiKeyTail}` }
}

async function credential(env: AppEnv['Bindings'], apiKey: string) {
  const { encryptionKey } = await readCryptoMaterial(env.DATA)
  return JSON.stringify(await encryptText(apiKey, encryptionKey))
}

function readConditional<T>(response: { notModified: true } | { notModified: false; data: T }): T {
  if (response.notModified) throw new MitceApiError('INVALID_RESPONSE')
  return response.data
}

function upstreamError(error: unknown) {
  if (!(error instanceof MitceApiError)) throw error
  switch (error.code) {
    case 'UNAUTHORIZED': return apiError(422, 'MITCE_UNAUTHORIZED', 'Mitce 拒绝了金钥，请检查金钥是否正确或已失效')
    case 'FORBIDDEN': return apiError(422, 'MITCE_FORBIDDEN', 'Mitce 金钥没有所需权限')
    case 'TIMEOUT': return apiError(503, 'MITCE_TIMEOUT', 'Mitce 响应超时，请稍后重试')
    case 'RATE_LIMITED': return apiError(429, 'MITCE_RATE_LIMITED', 'Mitce 请求过于频繁，请稍后重试')
    default: return apiError(503, 'MITCE_UNAVAILABLE', '暂时无法读取 Mitce 数据')
  }
}

export const providerAccountRoutes = new Hono<AppEnv>()
  .get('/', async c => {
    const { results } = await c.env.DB.prepare(`SELECT ${publicColumns} FROM provider_accounts ORDER BY created_at, id`).all<AccountRow>()
    return c.json({ accounts: results.map(publicAccount) })
  })
  .post('/', async c => {
    const parsed = accountFields.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) throw apiError(400, 'INVALID_PROVIDER_ACCOUNT', '请输入账户名称和有效的 Mitce 金钥')
    const { name, apiKey } = parsed.data
    const row = await c.env.DB.prepare(`INSERT INTO provider_accounts (id, name, api_key_encrypted, api_key_tail, created_at)
      VALUES (?, ?, ?, ?, ?) RETURNING ${publicColumns}`)
      .bind(crypto.randomUUID(), name, await credential(c.env, apiKey), apiKey.slice(-4), new Date().toISOString()).first<AccountRow>()
    return c.json({ account: publicAccount(row!) }, 201)
  })
  .patch('/:id', async c => {
    const parsed = accountUpdate.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) throw apiError(400, 'INVALID_PROVIDER_ACCOUNT', '请输入有效的账户名称或 Mitce 金钥')
    const { name, apiKey } = parsed.data
    const db = c.env.DB
    const id = c.req.param('id')
    const row = apiKey === undefined
      ? await db.prepare(`UPDATE provider_accounts SET name = ? WHERE id = ? RETURNING ${publicColumns}`).bind(name, id).first<AccountRow>()
      : await db.prepare(`UPDATE provider_accounts SET name = COALESCE(?, name), api_key_encrypted = ?, api_key_tail = ?,
          status = 'untested', last_tested_at = NULL, last_test_message = NULL, balance_micro_usd = NULL, workspace_count = NULL
          WHERE id = ? RETURNING ${publicColumns}`)
        .bind(name ?? null, await credential(c.env, apiKey), apiKey.slice(-4), id).first<AccountRow>()
    if (!row) throw apiError(404, 'PROVIDER_ACCOUNT_NOT_FOUND', '供应账户不存在')
    return c.json({ account: publicAccount(row) })
  })
  .delete('/:id', async c => {
    const db = c.env.DB
    const id = c.req.param('id')
    const result = await db.prepare(`DELETE FROM provider_accounts WHERE id=?1
      AND NOT EXISTS (SELECT 1 FROM provider_templates WHERE provider_account_id=?1)
      AND NOT EXISTS (SELECT 1 FROM provider_pools WHERE provider_account_id=?1)`).bind(id).run()
    if (!result.meta.changes) {
      if (await db.prepare('SELECT 1 FROM provider_accounts WHERE id=?').bind(id).first()) {
        throw apiError(409, 'PROVIDER_ACCOUNT_IN_USE', '供应账户仍有关联的供应模板或资源池')
      }
      throw apiError(404, 'PROVIDER_ACCOUNT_NOT_FOUND', '供应账户不存在')
    }
    return c.json({ ok: true })
  })
  .post('/:id/test', async c => {
    const id = c.req.param('id')
    const startedAt = new Date().toISOString()
    const { client, encrypted } = await accountClient(c.env, id)
    let balance: number | null = null
    let count: number | null = null
    let failure: ReturnType<typeof upstreamError> | undefined
    try {
      const [dashboard, billing] = await Promise.all([client.getDashboard(), client.getBillingOverview()])
      const { workspaces } = readConditional(dashboard) ?? {}
      if (!Array.isArray(workspaces) || !Number.isSafeInteger(billing?.balance)) {
        throw new MitceApiError('INVALID_RESPONSE')
      }
      count = workspaces.length
      balance = billing.balance
    } catch (error) {
      failure = upstreamError(error)
    }
    const row = await c.env.DB.prepare(`UPDATE provider_accounts SET status = ?, last_tested_at = ?, last_test_message = ?,
        balance_micro_usd = ?, workspace_count = ?
      WHERE id = ? AND api_key_encrypted = ? AND (last_tested_at IS NULL OR last_tested_at <= ?) RETURNING ${publicColumns}`)
      .bind(failure ? 'failed' : 'connected', startedAt, failure?.message ?? '连接成功', balance, count, id, encrypted, startedAt).first<AccountRow>()
    if (!row) throw apiError(409, 'PROVIDER_TEST_SUPERSEDED', '账户或测试结果已更新，请重试')
    if (failure) throw failure
    return c.json({ account: publicAccount(row) })
  })
  .get('/:id/catalog', async c => {
    const { client } = await accountClient(c.env, c.req.param('id'))
    return c.json(await readUpstream(async () => readConditional(await client.getCatalog())))
  })
  .get('/:id/catalog/countries/:code', async c => {
    const code = c.req.param('code')
    if (!/^[A-Za-z]{2}$/u.test(code)) throw apiError(400, 'INVALID_PROVIDER_COUNTRY', '请选择有效的国家或地区')
    const { client } = await accountClient(c.env, c.req.param('id'))
    return c.json(await readUpstream(async () => readConditional(await client.getCountryRegions(code))))
  })
  .get('/:id/catalog/protocols', async c => {
    const query = getRegionQuery(c.req.queries('regionId'))
    const { client } = await accountClient(c.env, c.req.param('id'))
    return c.json(await readUpstream(() => client.getProtocols(query)))
  })
  .get('/:id/catalog/speed-options', async c => {
    const query = getRegionQuery(c.req.queries('regionId'))
    const { client } = await accountClient(c.env, c.req.param('id'))
    return c.json(await readUpstream(async () => readConditional(await client.getSpeedOptions(query))))
  })
  .get('/:id/payg-rate', async c => {
    const { client } = await accountClient(c.env, c.req.param('id'))
    return c.json(await readUpstream(client.getPaygRate))
  })
  .get('/:id/workspaces', async c => {
    const { client } = await accountClient(c.env, c.req.param('id'))
    return c.json(await readUpstream(client.listWorkspaces))
  })

async function readUpstream<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error) {
    throw upstreamError(error)
  }
}

function getRegionQuery(values: string[] | undefined) {
  const parsed = regionIds.safeParse(values)
  if (!parsed.success) throw apiError(400, 'INVALID_PROVIDER_REGIONS', '请选择有效的目录地区')
  return { regionId: parsed.data }
}

async function accountClient(env: AppEnv['Bindings'], id: string) {
  const row = await env.DB.prepare('SELECT api_key_encrypted FROM provider_accounts WHERE id = ?')
    .bind(id).first<{ api_key_encrypted: string }>()
  if (!row) throw apiError(404, 'PROVIDER_ACCOUNT_NOT_FOUND', '供应账户不存在')
  const encrypted = row.api_key_encrypted
  const { encryptionKey } = await readCryptoMaterial(env.DATA)
  const apiKey = await decryptText(JSON.parse(encrypted), encryptionKey)
  return { client: createMitceClient({ apiKey }), encrypted }
}
