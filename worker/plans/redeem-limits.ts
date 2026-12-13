import { refundWindowHit, windowStartFor } from '../accounts/rate-limit.js'
import { apiError } from '../platform/api-error.js'
import { sha256Base64Url } from '../platform/hash.js'

type Rule = [bucket: string, subject: string, limit: number, seconds: number]

export const planRedeemLimits = {
  user: 30,
  userWindow: 600,
  generation: 30,
  generationWindow: 3600,
  quantity: 100,
  activationUser: 10,
  activationWindow: 60,
  revokeUser: 30,
  revokeWindow: 600,
} as const

function limited(retryAfter: number) {
  return apiError(429, 'REDEMPTION_RATE_LIMITED', '操作过于频繁，请稍后重试', { retryAfter })
}

function consume(db: D1Database, [bucket, subject, limit, seconds]: Rule, now: number) {
  const start = windowStartFor(now, seconds)
  return db.prepare(`INSERT INTO rate_limits (bucket, subject, window_start, count, expires_at)
    VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(bucket, subject, window_start) DO UPDATE SET count = count + 1 WHERE count < ?`)
    .bind(bucket, subject, start, start + seconds, limit)
}

const failures: Rule = ['plan_redeem_failure', 'global', 300, 60]

export async function limitPlanRedeem(db: D1Database, user: string, address: string | undefined, sessionVersion: number) {
  const now = Math.floor(Date.now() / 1000)
  const [bucket, subject, limit, seconds] = failures
  const source = await sha256Base64Url(address ? `ip:${address}` : `session:${user}:${sessionVersion}`)
  // N07: the global attempt bucket is only reserved AFTER the user and
  // source buckets both admit the request. A locally limited (or abusive)
  // account therefore fails without consuming the shared global quota that
  // legitimate users depend on. Reservations that lose the race are refunded.
  const userRule: Rule = ['plan_redeem_user', user, planRedeemLimits.user, planRedeemLimits.userWindow]
  const sourceRule: Rule = ['plan_redeem_source', source, 80, 600]
  const [userHit, sourceHit] = await db.batch([
    consume(db, userRule, now),
    consume(db, sourceRule, now),
  ])
  const userAdmitted = userHit.meta.changes === 1
  const sourceAdmitted = sourceHit.meta.changes === 1
  const refund = async () => {
    if (userAdmitted) await refundWindowHit(db, userRule[0], userRule[1], windowStartFor(now, userRule[3]))
    if (sourceAdmitted) await refundWindowHit(db, sourceRule[0], sourceRule[1], windowStartFor(now, sourceRule[3]))
  }
  if (!userAdmitted || !sourceAdmitted) {
    await refund()
    throw limited(planRedeemLimits.userWindow - now % planRedeemLimits.userWindow)
  }
  const failureCount = await db.prepare('SELECT count FROM rate_limits WHERE bucket=? AND subject=? AND window_start=?')
    .bind(bucket, subject, windowStartFor(now, seconds)).first<{ count?: number }>()
  if (Number(failureCount?.count) >= limit) {
    await refund()
    throw limited(planRedeemLimits.userWindow - now % planRedeemLimits.userWindow)
  }
  const globalHit = await consume(db, ['plan_redeem_attempt', 'global', 1200, 60], now).run()
  if (globalHit.meta.changes !== 1) {
    await refund()
    throw limited(planRedeemLimits.userWindow - now % planRedeemLimits.userWindow)
  }
  if (crypto.getRandomValues(new Uint8Array(1))[0] === 0) {
    await db.prepare(`DELETE FROM rate_limits WHERE rowid IN (
      SELECT rowid FROM rate_limits WHERE expires_at < ? AND bucket GLOB 'plan_redeem_*' LIMIT 512
    )`).bind(now - 3600).run()
  }
}

export async function recordPlanRedeemFailure(db: D1Database) {
  await consume(db, failures, Math.floor(Date.now() / 1000)).run()
}

export async function limitPlanCodeGeneration(db: D1Database, actor: string) {
  const now = Math.floor(Date.now() / 1000)
  const result = await consume(db, ['plan_redeem_generation', actor, planRedeemLimits.generation, planRedeemLimits.generationWindow], now).run()
  if (result.meta.changes !== 1) throw limited(planRedeemLimits.generationWindow - now % planRedeemLimits.generationWindow)
}

export async function limitPlanOperation(db: D1Database, user: string, operation: 'activation' | 'revoke') {
  const now = Math.floor(Date.now() / 1000)
  const limit = planRedeemLimits[`${operation}User`]
  const seconds = planRedeemLimits[`${operation}Window`]
  const result = await consume(db, [`plan_redeem_${operation}`, user, limit, seconds], now).run()
  if (result.meta.changes !== 1) throw limited(seconds - now % seconds)
}

export async function limitPlanRequest(db: D1Database, bucket: string, actor: string, limit: number) {
  const now = Math.floor(Date.now() / 1000)
  const result = await consume(db, [bucket, actor, limit, 60], now).run()
  if (result.meta.changes !== 1) throw apiError(429, 'RATE_LIMITED', '操作过于频繁，请稍后重试', { retryAfter: 60 - now % 60 })
}
