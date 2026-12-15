import type { Context } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { createCatalogSource, updateCatalogGroup } from '../catalog/admin-service.js'
import { CatalogImportError, refreshSource, type SourceOperationResult } from '../catalog/import-service.js'
import { readCatalog } from '../catalog/repository.js'
import { RemoteFetchError } from '../catalog/remote.js'
import { groupIdSchema, type SourceId } from '../catalog/schema.js'
import { getSetting, putSetting } from '../db/settings-repository.js'
import { revealPlanToken } from '../plans/tokens.js'
import type { SubscriptionTokenRow } from '../plans/repository.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'

export const ONE_TIME_OPS_HEADER = 'X-One-Time-Ops-Key'
export const ONE_TIME_OPS_CONSUMED_KEY = 'one_time_ops_consumed_at'
const AGGREGATE_USER_ID = 'usr_2'

const bodySchema = z.strictObject({
  name: z.string().trim().min(1).max(128),
  url: z.string().min(1),
  refreshIntervalMinutes: z.number().int().positive().refine((value) => value % 15 === 0),
  groupId: groupIdSchema,
})

const notFoundBody = { error: { code: 'NOT_FOUND', message: '请求的资源不存在' } } as const

function hide(c: Context<AppEnv>) {
  return c.json(notFoundBody, 404)
}

async function timingSafeEqualText(left: string, right: string): Promise<boolean> {
  const encoder = new TextEncoder()
  const [leftDigest, rightDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(left)),
    crypto.subtle.digest('SHA-256', encoder.encode(right)),
  ])
  return crypto.subtle.timingSafeEqual(new Uint8Array(leftDigest), new Uint8Array(rightDigest))
}

function syncSummary(result: SourceOperationResult) {
  return {
    success: result.success,
    errorCode: result.errorCode ?? result.source.lastErrorCode ?? null,
    detectedFormat: result.source.detectedFormat ?? null,
    httpStatus: result.source.sync?.httpStatus ?? null,
    durationMs: result.source.sync?.durationMs ?? null,
    warningCount: result.source.warnings.length,
    changes: result.changes ?? null,
  }
}

function syncFailed(sourceId: string, groupId: string, code: string, sync: ReturnType<typeof syncSummary> | { success: false; errorCode: string }): never {
  throw apiError(422, code, '来源同步失败，未标记完成，可使用相同名称重试', { sourceId, groupId, sync })
}

async function bindSource(env: Env, groupId: string, sourceId: SourceId) {
  const snapshot = await readCatalog(env)
  const group = snapshot.groups.find((item) => item.id === groupId)
  if (!group) throw apiError(404, 'GROUP_NOT_FOUND', '分组不存在')
  const sourceIds = group.sourceIds.includes(sourceId) ? group.sourceIds : [...group.sourceIds, sourceId]
  await updateCatalogGroup(env, groupId, {
    name: group.name,
    sourceIds,
    includedNodeIds: group.includedNodeIds,
    excludedNodeIds: group.excludedNodeIds,
    nodeOrder: group.nodeOrder,
    ...(group.rules ? { rules: group.rules } : {}),
  })
}

async function syncSource(env: Env, sourceId: string, groupId: string) {
  let result: SourceOperationResult
  try {
    result = await refreshSource(env, sourceId)
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (error instanceof RemoteFetchError || error instanceof CatalogImportError) {
      syncFailed(sourceId, groupId, error.code, { success: false, errorCode: error.code })
    }
    throw error
  }
  const sync = syncSummary(result)
  if (!result.success) syncFailed(sourceId, groupId, sync.errorCode ?? 'OPS_SYNC_FAILED', sync)
  return sync
}

async function aggregateSubscriptionPath(env: Env): Promise<{ subscriptionPath: string | null; subscriptionPathNote?: string }> {
  try {
    const row = await env.DB.prepare(
      `SELECT id, scope, user_id, user_plan_id, token_digest, token_ciphertext, revoked_at, created_at
       FROM subscription_tokens
       WHERE scope = 'aggregate' AND user_id = ? AND revoked_at IS NULL
       LIMIT 1`,
    ).bind(AGGREGATE_USER_ID).first<SubscriptionTokenRow>()
    if (!row?.token_ciphertext) {
      return { subscriptionPath: null, subscriptionPathNote: '未找到 usr_2 的有效 aggregate 订阅令牌' }
    }
    const raw = await revealPlanToken(env, row)
    if (!raw) return { subscriptionPath: null, subscriptionPathNote: 'aggregate 订阅令牌无法解密' }
    return { subscriptionPath: `/s/${raw}` }
  } catch {
    return { subscriptionPath: null, subscriptionPathNote: 'aggregate 订阅令牌无法解密' }
  }
}

export async function oneTimeAddSource(c: Context<AppEnv>) {
  if (await getSetting(c.env.DB, ONE_TIME_OPS_CONSUMED_KEY) !== null) return hide(c)

  const expected = c.env.OPS_ONE_TIME_KEY ?? ''
  const provided = c.req.header(ONE_TIME_OPS_HEADER) ?? ''
  const equal = await timingSafeEqualText(provided, expected)
  if (expected.length === 0 || provided.length === 0 || !equal) return hide(c)

  const input = await readJson(c, bodySchema, 422, { includeValidationDetails: false })
  const snapshot = await readCatalog(c.env)
  if (!snapshot.groups.some((group) => group.id === input.groupId)) {
    throw apiError(404, 'GROUP_NOT_FOUND', '分组不存在')
  }
  // A failed attempt can leave this name in the catalog without the consumed marker.
  // Reuse that source (prefer remote) so a retry does not create a second one.
  const matches = snapshot.sources.filter((source) => source.name === input.name)
  const existing = matches.find((source) => source.type === 'remote') ?? matches[0]
  const sourceId = existing?.id ?? (await createCatalogSource(c.env, {
    type: 'remote',
    name: input.name,
    url: input.url,
    headers: {},
    refreshIntervalMinutes: input.refreshIntervalMinutes,
  })).source.id

  await bindSource(c.env, input.groupId, sourceId)
  const sync = await syncSource(c.env, sourceId, input.groupId)
  const subscription = await aggregateSubscriptionPath(c.env)
  await putSetting(c.env.DB, ONE_TIME_OPS_CONSUMED_KEY, new Date().toISOString())
  return c.json({
    sourceId,
    groupId: input.groupId,
    sync,
    subscriptionPath: subscription.subscriptionPath,
    ...(subscription.subscriptionPath === null ? { subscriptionPathNote: subscription.subscriptionPathNote } : {}),
  })
}
