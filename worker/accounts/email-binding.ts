import { batch, queryFirst, type AppDatabase } from '../db/db.js'
import { ACCOUNTS_D1_READY_KEY, isModuleReady, type DataEnv } from '../db/module-switch.js'
import { apiError } from '../platform/api-error.js'
import { findUserByEmailNormalized, findUserById } from './d1-repository.js'
import {
  consumeVerificationStatement,
  findPendingVerification,
  issueVerificationCode,
  verifyPendingVerification,
} from './email-verification.js'
import { normalizeEmail, type AccountUser } from './schema.js'

// Binding an email to an existing (email-less) account. Since batch 5 the
// codes themselves are issued and verified by the unified verification
// service (worker/accounts/email-verification.ts, purpose 'bind_email');
// this module keeps the binding-specific rules: the D1 gate, the
// already-bound check, and mailbox occupancy (a bound address, or another
// account's pending verification, occupies the address).
async function requireD1(env: DataEnv): Promise<AppDatabase> {
  if (!(await isModuleReady(env.DB, ACCOUNTS_D1_READY_KEY))) {
    throw apiError(409, 'EMAIL_BIND_UNAVAILABLE', '邮箱绑定暂不可用')
  }
  return env.DB
}

export async function assertEmailFree(db: AppDatabase, emailNormalized: string, userId: string, nowIso: string): Promise<void> {
  const owner = await findUserByEmailNormalized(db, emailNormalized)
  if (owner && owner.id !== userId) throw apiError(409, 'EMAIL_TAKEN', '该邮箱已被使用')
  // An unconsumed, unexpired verification by another account also occupies
  // the address, so two accounts cannot race to bind the same mailbox.
  const pending = await queryFirst<{ id: number }>(
    db
      .prepare(
        `SELECT id FROM email_verifications
         WHERE email_normalized = ? AND user_id != ? AND consumed_at IS NULL AND expires_at > ?`,
      )
      .bind(emailNormalized, userId, nowIso),
  )
  if (pending) throw apiError(409, 'EMAIL_TAKEN', '该邮箱已被使用')
}

export async function requestEmailBind(
  env: DataEnv,
  user: AccountUser,
  rawEmail: string,
): Promise<{ email: string; expiresAt: string }> {
  const db = await requireD1(env)
  if (user.emailVerifiedAt) throw apiError(409, 'EMAIL_ALREADY_BOUND', '账户已绑定邮箱')
  const email = normalizeEmail(rawEmail)
  await assertEmailFree(db, email, user.id, new Date().toISOString())

  const { expiresAt } = await issueVerificationCode(db, { email, purpose: 'bind_email', userId: user.id })
  return { email, expiresAt }
}

export async function confirmEmailBind(
  env: DataEnv,
  user: AccountUser,
  code: string,
): Promise<AccountUser> {
  const db = await requireD1(env)
  if (user.emailVerifiedAt) throw apiError(409, 'EMAIL_ALREADY_BOUND', '账户已绑定邮箱')

  const pending = await findPendingVerification(db, { purpose: 'bind_email', userId: user.id })
  if (!pending) throw apiError(400, 'NO_PENDING_BIND', '请先获取验证码')
  // N04: verify without consuming, then commit consumption and the binding
  // in ONE atomic batch (see below), so a mid-flight failure can no longer
  // leave a consumed code with no binding, or two racing binds.
  const verified = await verifyPendingVerification(db, {
    email: pending.emailNormalized,
    purpose: 'bind_email',
    code,
  })
  if (!verified.ok) {
    if (verified.reason === 'expired') throw apiError(410, 'CODE_EXPIRED', '验证码已过期')
    if (verified.reason === 'locked') throw apiError(429, 'TOO_MANY_ATTEMPTS', '验证码尝试次数过多，请重新获取')
    throw apiError(401, 'INVALID_CODE', '验证码错误')
  }
  if (verified.verification.id !== pending.id) throw apiError(401, 'INVALID_CODE', '验证码错误')

  const nowIso = new Date().toISOString()
  await assertEmailFree(db, pending.emailNormalized, user.id, nowIso)
  // N04 atomic guard: the user row only moves when it is still unbound,
  // enabled, not deleted, at the expected session version, no other account
  // holds the address, and the verification row was consumed by THIS batch
  // and is still unexpired. Anything else rolls the whole batch back.
  const results = await batch(db, [
    consumeVerificationStatement(db, verified.verification.id, nowIso),
    db
      .prepare(`UPDATE users SET email = ?, email_normalized = ?, email_verified_at = ?, updated_at = ?
        WHERE id = ? AND session_version = ? AND enabled = 1 AND deleted_at IS NULL AND email IS NULL
          AND NOT EXISTS (SELECT 1 FROM users other WHERE other.email_normalized = ? AND other.id <> ?)
          AND EXISTS (SELECT 1 FROM email_verifications
            WHERE id = ? AND user_id = ? AND consumed_at = ? AND expires_at > ?)`)
      .bind(pending.email, pending.emailNormalized, nowIso, nowIso,
        user.id, user.sessionVersion, pending.emailNormalized, user.id,
        verified.verification.id, user.id, nowIso, nowIso),
    // Drop any other pending verifications of this account; the address is
    // bound now and leftovers must not stay usable.
    db
      .prepare('DELETE FROM email_verifications WHERE user_id = ? AND consumed_at IS NULL AND changes() = 1')
      .bind(user.id),
  ])
  if (results[1].meta.changes !== 1) {
    if (results[0].meta.changes !== 1) throw apiError(401, 'INVALID_CODE', '验证码错误')
    throw apiError(409, 'EMAIL_BIND_CONFLICT', '账户或邮箱状态已变化，请重新操作')
  }
  const updated = await findUserById(db, user.id)
  if (!updated) throw new Error('Accounts snapshot is corrupt')
  return updated
}
