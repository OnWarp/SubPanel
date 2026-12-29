import type { AppEnv } from '../app-env.js'
import { apiError } from '../platform/api-error.js'
import { decryptText, readCryptoMaterial } from '../platform/crypto.js'
import { createMitceClient, MitceApiError } from './mitce/client.js'
import type { TrafficPlanCatalog } from './mitce/types.js'

export async function readTrafficPlans(client: ReturnType<typeof createMitceClient>): Promise<TrafficPlanCatalog> {
  return readUpstream(async () => {
    const { workspaces } = await client.listWorkspaces()
    if (!Array.isArray(workspaces)) throw new MitceApiError('INVALID_RESPONSE')
    const workspace = workspaces.find(item => !item.deleted)
    if (!workspace) return { plans: [], workspaces: [] }
    const data = await client.getTrafficPlan(workspace.number)
    if (!Array.isArray(data?.plans) || !Array.isArray(data.workspaces)) throw new MitceApiError('INVALID_RESPONSE')
    return { plans: data.plans, workspaces: data.workspaces }
  })
}

export function readConditional<T>(response: { notModified: true } | { notModified: false; data: T }): T {
  if (response.notModified) throw new MitceApiError('INVALID_RESPONSE')
  return response.data
}

export function upstreamError(error: unknown) {
  if (!(error instanceof MitceApiError)) throw error
  switch (error.code) {
    case 'UNAUTHORIZED': return apiError(422, 'MITCE_UNAUTHORIZED', 'Mitce 拒绝了金钥，请检查金钥是否正确或已失效')
    case 'FORBIDDEN': return apiError(422, 'MITCE_FORBIDDEN', 'Mitce 金钥没有所需权限')
    case 'TIMEOUT': return apiError(503, 'MITCE_TIMEOUT', 'Mitce 响应超时，请稍后重试')
    case 'RATE_LIMITED': return apiError(429, 'MITCE_RATE_LIMITED', 'Mitce 请求过于频繁，请稍后重试')
    default: return apiError(503, 'MITCE_UNAVAILABLE', '暂时无法读取 Mitce 数据')
  }
}

export async function readUpstream<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error) {
    throw upstreamError(error)
  }
}

export async function accountClient(env: AppEnv['Bindings'], id: string) {
  const row = await env.DB.prepare('SELECT api_key_encrypted FROM provider_accounts WHERE id = ?')
    .bind(id).first<{ api_key_encrypted: string }>()
  if (!row) throw apiError(404, 'PROVIDER_ACCOUNT_NOT_FOUND', '供应账户不存在')
  const encrypted = row.api_key_encrypted
  const { encryptionKey } = await readCryptoMaterial(env.DATA)
  const apiKey = await decryptText(JSON.parse(encrypted), encryptionKey)
  return { client: createMitceClient({ apiKey }), encrypted }
}
