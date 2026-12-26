import type { Handler, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { deleteApp, readAppsState } from '../apps/service.js'
import type { AppsSnapshot } from '../apps/schema.js'
import { APPS_D1_READY_KEY, isModuleReady } from '../db/module-switch.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'

// One-time operations endpoint to delete the MoneyBack client-download entry
// (app_2 with its plt_1 iOS platform) through the same deleteApp service the
// admin action uses, so the apps snapshot metadata stays consistent. It is
// authorized by the OPS_ONE_TIME_KEY worker secret through a constant-time
// x-ops-secret check; a missing, short or mismatched key answers 404. The
// exact production shape (MoneyBack app_2/plt_1 present, FlClash Windows
// app_1/plt_2 present and enabled) is verified before anything is claimed or
// deleted, a system_settings claim is taken atomically before the run and
// only kept (as the consumed marker) on success, so a failed run can be
// retried while a clean success cannot be replayed. Remove this file, its
// app.ts wiring and the OPS_ONE_TIME_KEY secret once the coordinator has run
// it.
export const DELETE_MONEYBACK_OPS_PATH = '/api/ops/delete-moneyback-20261226'
const consumedKey = 'ops_delete_moneyback_20261226_consumed'

const requestSchema = z.strictObject({ action: z.literal('delete-moneyback') })

async function authenticated(expected?: string, supplied?: string) {
  if (!expected || !supplied || expected.length < 32 || supplied.length < 32) return false
  const encoder = new TextEncoder()
  const [left, right] = await Promise.all([expected, supplied].map(secret =>
    crypto.subtle.digest('SHA-256', encoder.encode(secret))))
  return crypto.subtle.timingSafeEqual(left, right)
}

export const authorizeDeleteMoneyback: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!await authenticated(c.env.OPS_ONE_TIME_KEY, c.req.header('x-ops-secret'))) {
    return c.json({ error: { code: 'NOT_FOUND' } }, 404)
  }
  await next()
}

function summarize(snapshot: AppsSnapshot) {
  return {
    revision: snapshot.revision,
    updatedAt: snapshot.updatedAt,
    apps: snapshot.apps.map(app => ({ id: app.id, name: app.name, enabled: app.enabled })),
    platforms: snapshot.platforms.map(platform => ({
      id: platform.id, appId: platform.appId, platform: platform.platform,
    })),
  }
}

function flclashIntact(snapshot: AppsSnapshot) {
  const flclash = snapshot.apps.find(app => app.id === 'app_1')
  const windows = snapshot.platforms.find(platform => platform.id === 'plt_2')
  return Boolean(flclash?.enabled && flclash.name.startsWith('FlClash')
    && windows?.appId === 'app_1' && windows.platform === 'windows')
}

export const deleteMoneybackOps: Handler<AppEnv> = async c => {
  const env = c.env
  try {
    await readJson(c, requestSchema, 400, { includeValidationDetails: false })
    if (!await isModuleReady(env.DB, APPS_D1_READY_KEY)) {
      throw apiError(503, 'APPS_D1_REQUIRED', '需要 D1 应用目录')
    }
    const consumed = await env.DB.prepare(
      'SELECT value FROM system_settings WHERE key = ?',
    ).bind(consumedKey).first()
    if (consumed) throw apiError(409, 'OPS_ALREADY_CONSUMED', '一次性删除已执行')
    const before = await readAppsState(env)
    const moneyback = before.apps.find(app => app.id === 'app_2')
    const ios = before.platforms.find(platform => platform.id === 'plt_1')
    if (moneyback?.name !== 'MoneyBack' || ios?.appId !== 'app_2' || ios.platform !== 'ios'
      || !flclashIntact(before)) {
      throw apiError(409, 'OPS_PRECONDITION_FAILED', '生产现状与预期不符，未删除')
    }
    const now = new Date().toISOString()
    const claim = await env.DB.prepare(
      'INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)',
    ).bind(consumedKey, JSON.stringify({ state: 'running', at: now }), now).run()
    if (!claim.meta.changes) {
      throw apiError(409, 'OPS_ALREADY_CONSUMED', '一次性删除已执行')
    }
    try {
      await deleteApp(env, 'app_2')
    } catch (error) {
      await env.DB.prepare('DELETE FROM system_settings WHERE key = ?')
        .bind(consumedKey).run().catch(() => undefined)
      throw error
    }
    const after = await readAppsState(env)
    const gone = !after.apps.some(app => app.id === 'app_2' || app.name === 'MoneyBack')
      && !after.platforms.some(platform => platform.id === 'plt_1' || platform.appId === 'app_2')
    const doneAt = new Date().toISOString()
    await env.DB.prepare(
      'UPDATE system_settings SET value = ?, updated_at = ? WHERE key = ?',
    ).bind(JSON.stringify({ state: 'consumed', at: doneAt }), doneAt, consumedKey).run()
    if (!gone || !flclashIntact(after)) {
      return c.json({ consumed: true, verified: false, before: summarize(before), after: summarize(after) }, 500)
    }
    return c.json({
      consumed: true,
      verified: true,
      deleted: { appId: 'app_2', platformIds: ['plt_1'] },
      before: summarize(before),
      after: summarize(after),
    })
  } catch (error) {
    if (error instanceof ApiError) return c.json({ error: { code: error.code } }, error.status)
    return c.json({ error: { code: 'OPS_DELETE_MONEYBACK_FAILED' } }, 500)
  }
}
