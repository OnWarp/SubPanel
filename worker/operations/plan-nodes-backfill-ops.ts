import type { Handler, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../app-env.js'
import { CATALOG_D1_READY_KEY, isModuleReady } from '../db/module-switch.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { readJson } from '../platform/http.js'
import { backfillPlanNodes } from '../plans/plan-nodes.js'

// One-time operations endpoint for the stage A plan-node backfill. It runs
// the exact backfillPlanNodes service the admin action uses, once: a claim
// row in system_settings is taken atomically before the run and only kept
// (as the consumed marker) when every plan reports no missing nodes, so a
// failed or incomplete run can be retried while a clean success cannot be
// replayed. Remove this file, its app.ts wiring and the OPS_ONE_TIME_KEY
// secret once the coordinator has run it.
export const PLAN_NODES_BACKFILL_OPS_PATH = '/api/ops/plan-nodes-backfill-20261225'
const consumedKey = 'ops_plan_nodes_backfill_20261225_consumed'

const requestSchema = z.strictObject({ action: z.literal('backfill') })

async function authenticated(expected?: string, supplied?: string) {
  if (!expected || !supplied || expected.length < 32 || supplied.length < 32) return false
  const encoder = new TextEncoder()
  const [left, right] = await Promise.all([expected, supplied].map(secret =>
    crypto.subtle.digest('SHA-256', encoder.encode(secret))))
  return crypto.subtle.timingSafeEqual(left, right)
}

export const authorizePlanNodesBackfill: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!await authenticated(c.env.OPS_ONE_TIME_KEY, c.req.header('x-ops-secret'))) {
    return c.json({ error: { code: 'NOT_FOUND' } }, 404)
  }
  await next()
}

export const planNodesBackfillOps: Handler<AppEnv> = async c => {
  const env = c.env
  try {
    await readJson(c, requestSchema, 400, { includeValidationDetails: false })
    if (!await isModuleReady(env.DB, CATALOG_D1_READY_KEY)) {
      throw apiError(503, 'CATALOG_D1_REQUIRED', '需要 D1 目录')
    }
    const now = new Date().toISOString()
    const claim = await env.DB.prepare(
      'INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)',
    ).bind(consumedKey, JSON.stringify({ state: 'running', at: now }), now).run()
    if (!claim.meta.changes) {
      throw apiError(409, 'OPS_ALREADY_CONSUMED', '一次性回填已执行')
    }
    try {
      const report = await backfillPlanNodes(env)
      const clean = report.plans.every(plan => plan.missingNodeIds.length === 0)
      if (!clean) {
        // Incomplete: release the claim so the operator can fix and retry.
        await env.DB.prepare('DELETE FROM system_settings WHERE key = ?')
          .bind(consumedKey).run()
        return c.json({ consumed: false, ...report }, 409)
      }
      const doneAt = new Date().toISOString()
      await env.DB.prepare(
        'UPDATE system_settings SET value = ?, updated_at = ? WHERE key = ?',
      ).bind(JSON.stringify({ state: 'consumed', at: doneAt }), doneAt, consumedKey).run()
      return c.json({ consumed: true, ...report })
    } catch (error) {
      await env.DB.prepare('DELETE FROM system_settings WHERE key = ?')
        .bind(consumedKey).run().catch(() => undefined)
      throw error
    }
  } catch (error) {
    if (error instanceof ApiError) return c.json({ error: { code: error.code } }, error.status)
    return c.json({ error: { code: 'OPS_BACKFILL_FAILED' } }, 500)
  }
}
