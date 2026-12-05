import { z } from 'zod'
import type { ActionContext } from '../admin/actions/registry.js'
import { auditStatement } from '../admin/audit.js'
import { activePlanGuard, planAudit, runIdempotent } from '../plans/admin-runtime.js'

export const testDeliveryOutput = z.strictObject({
  id: z.uuid(), status: z.enum(['sent', 'failed', 'needs_review']),
  ok: z.boolean(), provider: z.enum(['smtp', 'resend', 'telegram']).nullable(),
})

type Result = z.infer<typeof testDeliveryOutput>

export async function registerTestDelivery(
  context: ActionContext, action: string, key: string, params: unknown,
  send: (deliveryId: string) => Promise<Omit<Result, 'id'>>,
  checks: D1PreparedStatement[] = [],
): Promise<Result> {
  const { DB: db } = context.env
  return runIdempotent(context, action, key, params, testDeliveryOutput, async insert => {
    const id = crypto.randomUUID()
    // A worker can stop after handing off to the provider. Keep a conservative
    // initial status and never automatically send this id again.
    const pending = { id, status: 'needs_review' as const, ok: false, provider: null }
    await db.batch([
      ...activePlanGuard(context), ...checks, ...insert(pending),
      db.prepare(`INSERT INTO admin_test_deliveries(id,action_id,actor_id,grant_id,status,created_at)
        VALUES (?,?,?,?,'needs_review',?)`).bind(id, action, context.principal.id, context.grantId || null, Date.now()),
      auditStatement(db, context.principal.id, action, 'test_delivery', id, planAudit(context)),
    ])
    const result = await send(id).catch(() => pending)
    await db.prepare('UPDATE admin_test_deliveries SET status=?, finished_at=? WHERE id=?')
      .bind(result.status, Date.now(), id).run()
    return { ...result, id }
  })
}
