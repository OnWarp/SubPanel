import { z } from 'zod'
import type { ActionContext } from '../admin/actions/registry.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { decryptText, encryptedValueSchema, readCryptoMaterial } from '../platform/crypto.js'
import { requireInBatch } from './service.js'

export function planAudit(context: Pick<ActionContext, 'grantId' | 'requestId'>): Record<string, unknown> {
  const { grantId, requestId } = context
  return grantId ? { source: 'mcp', grantId, requestId } : { source: 'web', requestId }
}

export function requireGlobalScope(userScope: ActionContext['userScope']) {
  if (userScope !== 'all') throw apiError(403, 'FORBIDDEN', '操作未获授权')
}

export function requireUserScope(userScope: ActionContext['userScope'], userId: string) {
  if (userScope !== 'all' && !userScope.includes(userId)) throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
}

export function rethrowPlanError(error: unknown, grantId: string): never {
  if (grantId && error instanceof ApiError) {
    if (error.code === 'IDEMPOTENCY_CONFLICT' || error.code === 'APPROVAL_EXPIRED') throw error
    if (error.status === 404) throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
    if (error.status === 403) throw apiError(403, 'FORBIDDEN', '操作未获授权')
    if (error.status === 409) throw apiError(409, 'VERSION_CONFLICT', '套餐资源或连接已更新')
    if (error.status === 400 || error.status === 422) throw apiError(400, 'VALIDATION_FAILED', '操作参数无效')
    if (error.status === 429) throw apiError(429, 'RATE_LIMITED', '请求过于频繁')
  }
  throw error
}

export async function requestDigest(value: unknown) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

type IdempotencyRow = { request_digest: string; result: string | null }

export async function readIdempotent(db: D1Database, grantId: string, actionId: string, key: string, digest: string) {
  const row = await db.prepare(`SELECT request_digest, result FROM mcp_idempotency
    WHERE grant_id=? AND action_id=? AND request_key=?`).bind(grantId, actionId, key).first<IdempotencyRow>()
  if (!row) return undefined
  if (row.request_digest !== digest) throw apiError(409, 'IDEMPOTENCY_CONFLICT', '重试键已用于不同参数')
  return row.result === null ? { pending: true as const } : JSON.parse(row.result) as unknown
}

export function idempotencyStatement(db: D1Database, grantId: string, actionId: string, key: string, digest: string, result: unknown, now = Date.now()) {
  return db.prepare(`INSERT INTO mcp_idempotency
    (grant_id, action_id, request_key, request_digest, result, expires_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(grantId, actionId, key, digest, JSON.stringify(result), now + 86_400_000)
}

export async function storeIdempotent(db: D1Database, grantId: string, actionId: string, key: string, result: unknown) {
  await db.prepare(`UPDATE mcp_idempotency SET result=? WHERE grant_id=? AND action_id=? AND request_key=?`)
    .bind(JSON.stringify(result), grantId, actionId, key).run()
}

export function isPendingClaim(value: unknown): value is { pending: true; planId?: string } {
  return Boolean(value && typeof value === 'object' && 'pending' in value && (value as { pending?: unknown }).pending === true)
}

export async function runIdempotent<T>(
  context: ActionContext,
  actionId: string,
  key: string,
  params: unknown,
  schema: z.ZodType<T>,
  run: (insert: (claim: unknown) => D1PreparedStatement[]) => Promise<T>,
  resolvePending?: (claim: { pending: true; planId?: string }) => Promise<T>,
): Promise<T> {
  const { grantId, env } = context
  if (!grantId) return run(() => [])
  const digest = await requestDigest(params)
  const finish = async (claim: { pending: true; planId?: string } | undefined) => {
    if (!claim || !resolvePending) return undefined
    const resolved = await resolvePending(claim)
    await storeIdempotent(env.DB, grantId, actionId, key, resolved)
    return schema.parse(resolved)
  }
  const existing = await readIdempotent(env.DB, grantId, actionId, key, digest)
  if (existing && !isPendingClaim(existing)) return schema.parse(existing)
  if (isPendingClaim(existing)) {
    const resolved = await finish(existing)
    if (resolved) return resolved
  }
  try {
    const value = await run(claim => [idempotencyStatement(env.DB, grantId, actionId, key, digest, claim)])
    const parsed = schema.parse(value)
    await storeIdempotent(env.DB, grantId, actionId, key, parsed)
    return parsed
  } catch (error) {
    const replay = await readIdempotent(env.DB, grantId, actionId, key, digest).catch(readError => {
      if (readError instanceof ApiError) throw readError
      return undefined
    })
    if (replay && !isPendingClaim(replay)) return schema.parse(replay)
    if (isPendingClaim(replay)) {
      const resolved = await finish(replay)
      if (resolved) return resolved
    }
    throw error
  }
}

export function maskSubscriptionUrl(url: string | null) {
  if (!url) return null
  const slash = url.lastIndexOf('/')
  return slash < 0 ? '••••••••' : `${url.slice(0, slash + 1)}••••••••`
}

export async function consumeSensitiveDelivery(db: D1Database, id: string, adminId: string, data?: KVNamespace) {
  const now = Date.now()
  const row = await db.prepare(`SELECT d.payload, d.expires_at, d.consumed_at FROM mcp_sensitive_deliveries d
    JOIN mcp_grants g ON g.id=d.grant_id WHERE d.id=? AND g.admin_id=?`).bind(id, adminId).first<{
      payload: string; expires_at: number; consumed_at: number | null
    }>()
  if (!row) throw apiError(404, 'OBJECT_NOT_FOUND', '交付不存在')
  if (row.consumed_at !== null || row.expires_at <= now) throw apiError(409, 'APPROVAL_EXPIRED', '交付已失效')
  // F08: only AES-GCM wrapped payloads are accepted; the legacy plaintext
  // compatibility path is removed, so an old cleartext row fails closed
  // instead of being handed out. Legacy rows are destroyed by migration
  // 0069 and the cron sweep.
  let payload = JSON.parse(row.payload) as unknown
  if (!data || !payload || typeof payload !== 'object' || !('encrypted' in payload)) {
    throw apiError(409, 'APPROVAL_EXPIRED', '交付已失效')
  }
  const material = await readCryptoMaterial(data)
  payload = JSON.parse(await decryptText(encryptedValueSchema.parse(payload.encrypted), material.encryptionKey)) as unknown
  const consumedAt = Date.now()
  const updated = await db.prepare(`UPDATE mcp_sensitive_deliveries SET consumed_at=?, payload='null'
    WHERE id=? AND consumed_at IS NULL AND expires_at>?`).bind(consumedAt, id, consumedAt).run()
  if (!updated.meta.changes) throw apiError(409, 'APPROVAL_EXPIRED', '交付已失效')
  return payload
}

export async function activeGrant(db: D1Database, grantId: string, grantRevision: number) {
  const grant = await db.prepare(`SELECT revision, resource, permissions, resource_scope FROM mcp_grants
    WHERE id=? AND revision=? AND revoked_at IS NULL AND paused_at IS NULL AND expires_at>?`)
    .bind(grantId, grantRevision, Date.now()).first<{
      revision: number; resource: string; permissions: string; resource_scope: string
    }>()
  if (!grant) throw apiError(403, 'FORBIDDEN', '连接不可用')
  return grant
}

export function activePlanGuard(context: Pick<ActionContext, 'env' | 'principal' | 'grantId' | 'grantRevision'>, now = Date.now()) {
  if (!context.grantId) return []
  return [requireInBatch(context.env.DB, `EXISTS (SELECT 1 FROM mcp_grants WHERE id=? AND revision=?
    AND revoked_at IS NULL AND paused_at IS NULL AND expires_at>?)
    AND EXISTS (SELECT 1 FROM users WHERE id=? AND role='admin' AND enabled=1 AND deleted_at IS NULL AND session_version=?)
    AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`,
  context.grantId, context.grantRevision, now, context.principal.id, context.principal.sessionVersion)]
}

export function approvalAddress(resource: string, id: string, kind: 'approval' | 'delivery' = 'approval') {
  return new URL(`/admin/settings/mcp?${kind}=${id}`, resource).href
}
