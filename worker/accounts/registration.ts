import { trialSubscriptionStatements } from '../delivery/plans.js'
import { batch, queryFirst, type AppDatabase } from '../db/db.js'
import { ACCOUNTS_SETTING_KEYS, readSettingMap, upsertSettingStatement } from '../db/module-switch.js'
import { getRegistrationMode, REGISTRATION_MODE_KEY, type RegistrationMode } from '../db/settings-repository.js'
import { apiError } from '../platform/api-error.js'
import { importLegacyInvites, findInviteCodeByCode, type InviteCodeRow } from './invite-codes.js'
import {
  CODE_TTL_MS,
  consumeVerificationStatement,
  generateVerificationCode,
  hashVerificationCodeForIssue,
  issueVerificationStatements,
  verifyPendingVerification,
} from './email-verification.js'
import { sendEmailVerificationCode } from './email.js'
import { findUserByEmailNormalized, findUserById, findUserByUsername } from './d1-repository.js'
import { hashPassword } from './password.js'
import { countWindowHits, refundWindowHit, reserveWindowHitStatement } from './rate-limit.js'
import { accountsUseD1 } from './repository.js'
import { emailInputSchema, normalizeEmail, type AccountUser } from './schema.js'
import type { DataEnv as DbDataEnv } from '../db/module-switch.js'

// Self-service registration (batch 6). Modes live in system_settings
// (`registration_mode`): 'closed' rejects everything, 'invite' requires a
// registration invite code, 'open' needs only an email verification code.
// The global domain whitelist (allowed_email_domains) applies whenever the
// table is non-empty.
const SEND_CODE_LIMIT = 5
const SEND_CODE_WINDOW_SECONDS = 60 * 60
const SEND_CODE_BUCKET = 'register_send'
// F07: cross-recipient abuse caps. Only the 'open' registration mode actually
// consumes email verification codes, so send-code is limited to that mode;
// source (per client IP) and global windows bound anonymous spraying.
const SEND_CODE_SOURCE_BUCKET = 'register_send_source'
const SEND_CODE_SOURCE_LIMIT = 20
const SEND_CODE_GLOBAL_BUCKET = 'register_send_global'
const SEND_CODE_GLOBAL_LIMIT = 100
const INVITE_CODE_FORMAT = /^[A-Za-z0-9_-]{43}$/

async function requireAccountsD1(env: DbDataEnv): Promise<AppDatabase> {
  if (!(await accountsUseD1(env))) {
    throw apiError(409, 'REGISTRATION_UNAVAILABLE', '注册暂不可用')
  }
  return env.DB
}

export async function getPublicRegistrationConfig(env: DbDataEnv): Promise<{ mode: RegistrationMode }> {
  if (!(await accountsUseD1(env))) return { mode: 'closed' }
  return { mode: await getRegistrationMode(env.DB) }
}

export async function listEmailDomains(db: AppDatabase): Promise<string[]> {
  const listed = await db.prepare('SELECT domain FROM allowed_email_domains ORDER BY domain ASC').all<{ domain: string }>()
  return listed.results.map((row) => row.domain)
}

export async function isEmailDomainAllowed(db: AppDatabase, emailNormalized: string): Promise<boolean> {
  const domains = await listEmailDomains(db)
  if (domains.length === 0) return true
  const domain = emailNormalized.slice(emailNormalized.lastIndexOf('@') + 1)
  return domains.includes(domain)
}

const domainSchema = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/

export async function addEmailDomain(db: AppDatabase, rawDomain: string, now = new Date(),
  before: (domain: string) => D1PreparedStatement[] = () => [],
): Promise<string> {
  const domain = rawDomain.trim().toLowerCase()
  if (!domainSchema.test(domain)) throw apiError(400, 'INVALID_DOMAIN', '域名格式不正确')
  const existing = await queryFirst<{ domain: string }>(
    db.prepare('SELECT domain FROM allowed_email_domains WHERE domain = ?').bind(domain),
  )
  if (existing) throw apiError(409, 'DOMAIN_EXISTS', '该域名已在白名单中')
  try {
    await db.batch([...before(domain),
      db.prepare('INSERT INTO allowed_email_domains (domain, created_at) VALUES (?, ?)').bind(domain, now.toISOString()),
    ])
  } catch (error) {
    if (error instanceof Error && error.message.includes('UNIQUE constraint failed: allowed_email_domains.domain')) {
      throw apiError(409, 'DOMAIN_EXISTS', '该域名已在白名单中')
    }
    throw error
  }
  return domain
}

export async function removeEmailDomain(db: AppDatabase, rawDomain: string, before: D1PreparedStatement[] = [],
  after?: (domain: string) => D1PreparedStatement,
): Promise<void> {
  const domain = rawDomain.trim().toLowerCase()
  const results = await db.batch([...before,
    db.prepare('DELETE FROM allowed_email_domains WHERE domain = ?').bind(domain),
    ...(after ? [after(domain)] : []),
  ])
  if (results[before.length].meta.changes === 0) throw apiError(404, 'DOMAIN_NOT_FOUND', '域名不存在')
}

export async function sendRegisterCode(
  env: DbDataEnv,
  rawEmail: string,
  options?: { now?: Date; sourceIp?: string },
): Promise<{ email: string }> {
  const now = options?.now ?? new Date()
  const db = await requireAccountsD1(env)
  const mode = await getRegistrationMode(db)
  if (mode === 'closed') throw apiError(403, 'REGISTRATION_CLOSED', '当前未开放注册')
  // N05: an invite code only proves registration qualification; the mailbox
  // still has to pass an email OTP in every open mode, so send-code stays
  // available in 'invite' mode too.
  if (mode !== 'open' && mode !== 'invite') throw apiError(403, 'EMAIL_CODE_NOT_REQUIRED', '当前注册模式无需邮箱验证码')
  const parsed = emailInputSchema.safeParse(rawEmail)
  if (!parsed.success) throw apiError(400, 'INVALID_EMAIL', '邮箱格式不正确')
  const email = parsed.data
  if (!(await isEmailDomainAllowed(db, email))) {
    throw apiError(403, 'EMAIL_DOMAIN_NOT_ALLOWED', '该邮箱域名不在允许注册范围内')
  }
  // Anti-enumeration: an already-registered address gets the same response
  // as a fresh one, but no code is issued for it.
  const existing = await findUserByEmailNormalized(db, email)
  if (existing) return { email }

  // F07: source (client IP), target (mailbox) and global quotas are reserved
  // atomically together with the code row in ONE batch; the resend cooldown
  // check and write ride the same commit point. If any reservation fails the
  // caller rejects without sending; a cooldown block maps to CODE_TOO_SOON.
  const nowIso = now.toISOString()
  const windowStart = Math.floor(now.getTime() / 1_000 / SEND_CODE_WINDOW_SECONDS) * SEND_CODE_WINDOW_SECONDS
  const windowEnd = windowStart + SEND_CODE_WINDOW_SECONDS
  const sourceKey = options?.sourceIp ?? 'unknown'
  // F07: read-check the quotas first so the common refusal paths write nothing,
  // then reserve atomically with the code row in ONE batch. A 0-change
  // statement does not roll a D1 batch back by itself, so each refusal path
  // below explicitly refunds the reservations or removes the issued row.
  const quotas: Array<[bucket: string, subject: string, limit: number]> = [
    [SEND_CODE_SOURCE_BUCKET, sourceKey, SEND_CODE_SOURCE_LIMIT],
    [SEND_CODE_BUCKET, email, SEND_CODE_LIMIT],
    [SEND_CODE_GLOBAL_BUCKET, 'global', SEND_CODE_GLOBAL_LIMIT],
  ]
  for (const [bucket, subject, limit] of quotas) {
    if ((await countWindowHits(db, bucket, subject, windowStart)) >= limit) {
      throw apiError(429, 'TOO_MANY_ATTEMPTS', '验证码发送过于频繁，请稍后再试')
    }
  }
  const reservations = quotas.map(([bucket, subject, limit]) =>
    reserveWindowHitStatement(db, bucket, subject, windowStart, windowEnd, limit))
  const code = generateVerificationCode()
  const expiresAt = new Date(now.getTime() + CODE_TTL_MS).toISOString()
  const tokenHash = await hashVerificationCodeForIssue('register', email, code)
  const issuance = issueVerificationStatements(db, {
    email, purpose: 'register', code, tokenHash, expiresAt, nowIso,
  })
  const results = await batch(db, [...reservations, ...issuance.statements])
  const quotaAdmitted = reservations.every((_, index) => results[index].meta.changes === 1)
  const issued = results[reservations.length + issuance.insertIndex].meta.changes === 1
  const refundQuotas = async () => {
    for (const [index, [bucket, subject]] of quotas.entries()) {
      if (results[index].meta.changes === 1) await refundWindowHit(db, bucket, subject, windowStart)
    }
  }
  if (!quotaAdmitted) {
    // Quota lost the race: no mail is sent; remove the code row if the insert
    // landed anyway, and refund whatever reservations did land.
    if (issued) {
      await db.prepare('DELETE FROM email_verifications WHERE email_normalized = ? AND purpose = ? AND consumed_at IS NULL AND created_at = ?')
        .bind(email, 'register', nowIso).run()
    } else {
      await refundQuotas()
    }
    throw apiError(429, 'TOO_MANY_ATTEMPTS', '验证码发送过于频繁，请稍后再试')
  }
  if (!issued) {
    // Cooldown refusal must not consume quota.
    await refundQuotas()
    throw apiError(429, 'CODE_TOO_SOON', '验证码发送过于频繁，请稍后再试')
  }
  try {
    await sendEmailVerificationCode({ to: email, code, purpose: 'register' })
  } catch (error) {
    // F07: if the mail never went out, remove the just-issued row again so
    // the resend cooldown does not block the recipient after a send failure.
    await db
      .prepare('DELETE FROM email_verifications WHERE email_normalized = ? AND purpose = ? AND consumed_at IS NULL AND created_at = ?')
      .bind(email, 'register', nowIso)
      .run()
    throw error
  }
  return { email }
}

export interface RegisterInput {
  username: string
  password: string
  email: string
  code?: string
  inviteCode?: string
}

function assertInviteUsable(invite: InviteCodeRow, nowIso: string): void {
  if (invite.disabled === 1) throw apiError(409, 'INVITE_CODE_DISABLED', '邀请码已停用')
  if (invite.expires_at !== null && Date.parse(invite.expires_at) <= Date.parse(nowIso)) {
    throw apiError(410, 'INVITE_CODE_EXPIRED', '邀请码已过期')
  }
  if (invite.max_uses !== null && invite.used_count >= invite.max_uses) {
    throw apiError(409, 'INVITE_CODE_EXHAUSTED', '邀请码已用完')
  }
}

export async function registerUser(
  env: DbDataEnv,
  input: RegisterInput,
  now = new Date(),
): Promise<AccountUser> {
  const db = await requireAccountsD1(env)
  const mode = await getRegistrationMode(db)
  if (mode === 'closed') throw apiError(403, 'REGISTRATION_CLOSED', '当前未开放注册')
  const nowIso = now.toISOString()
  const email = normalizeEmail(input.email)

  if (!(await isEmailDomainAllowed(db, email))) {
    throw apiError(403, 'EMAIL_DOMAIN_NOT_ALLOWED', '该邮箱域名不在允许注册范围内')
  }

  // F12: the registration proof (invite code or email verification code) is
  // verified BEFORE any uniqueness probe, so an unauthenticated caller cannot
  // use the conflict response to enumerate retained usernames or emails.
  let invite: InviteCodeRow | null = null
  if (mode === 'invite' || (input.inviteCode !== undefined && input.inviteCode !== '')) {
    if (!input.inviteCode) throw apiError(400, 'INVITE_CODE_REQUIRED', '请输入邀请码')
    if (!INVITE_CODE_FORMAT.test(input.inviteCode)) throw apiError(400, 'INVALID_INVITE_CODE', '邀请码无效')
    await importLegacyInvites(env)
    invite = await findInviteCodeByCode(db, input.inviteCode)
    if (!invite) throw apiError(400, 'INVALID_INVITE_CODE', '邀请码无效')
    assertInviteUsable(invite, nowIso)
  }

  // N05: the invite code only proves registration qualification. The email
  // OTP is required in every mode, and only its verified row earns
  // email_verified_at — an invite alone never marks the mailbox verified.
  const verification = await verifyPendingVerification(db, { email, purpose: 'register', code: input.code ?? '' })
  if (!verification.ok) {
    if (verification.reason === 'none') throw apiError(400, 'NO_PENDING_CODE', '请先获取验证码')
    if (verification.reason === 'expired') throw apiError(410, 'CODE_EXPIRED', '验证码已过期')
    if (verification.reason === 'locked') throw apiError(429, 'TOO_MANY_ATTEMPTS', '验证码尝试次数过多，请重新获取')
    throw apiError(401, 'INVALID_CODE', '验证码错误')
  }

  // Advisory uniqueness check AFTER the proof is verified; the database
  // unique indexes remain the actual guard inside the atomic batch below.
  // F12: one non-distinguishing conflict for username and email alike.
  if (await findUserByUsername(db, input.username) || await findUserByEmailNormalized(db, email)) {
    throw apiError(409, 'REGISTRATION_CONFLICT', '用户名或邮箱已被注册')
  }

  const password = await hashPassword(input.password)
  for (let attempt = 0; ; attempt++) {
    const settings = await readSettingMap(db, [ACCOUNTS_SETTING_KEYS.nextUserId, ACCOUNTS_SETTING_KEYS.revision])
    const stored = settings.get(ACCOUNTS_SETTING_KEYS.nextUserId)
    const revision = settings.get(ACCOUNTS_SETTING_KEYS.revision) ?? 0
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 ||
      (stored !== undefined && (typeof stored !== 'number' || !Number.isSafeInteger(stored) || stored < 1))) {
      throw new Error('Accounts snapshot is corrupt')
    }
    // Only scan the ID index on bootstrap or when a collision suggests a stale counter.
    let next = stored ?? 1
    if (stored === undefined || attempt > 0) {
      const highest = await db.prepare('SELECT MAX(CAST(substr(id, 5) AS INTEGER)) AS highest FROM users')
        .first<number>('highest')
      next = Math.max(next, (highest ?? 0) + 1)
    }
    if (!Number.isSafeInteger(next + 1)) throw new Error('Invalid user ID counter')
    const userId = `usr_${next}`
    // F09: re-read the clock AFTER the PBKDF2 work, so the policy and expiry
    // checks that run at submit time do not use a timestamp captured before
    // hashing.
    const commitIso = new Date().toISOString()

    // One D1 batch consumes the email code and the invitation, then inserts
    // the user guarded by changes(). Unique failures roll back consumption.
    // Keep redemption immediately after the user insert: trial grants also
    // change SQLite's changes() value. Both are guarded against losing races.
    const statements: D1PreparedStatement[] = []
    statements.push(consumeVerificationStatement(db, verification.verification.id, commitIso))
    if (invite) {
      statements.push(
        db
          .prepare(
            `UPDATE invite_codes SET used_count = used_count + 1
             WHERE changes() = 1 AND id = ? AND disabled = 0
               AND (expires_at IS NULL OR expires_at > ?)
               AND (max_uses IS NULL OR used_count < max_uses)`,
          )
          .bind(invite.id, commitIso),
      )
    }
    // F09: the registration mode and the email-domain whitelist are re-checked
    // inside the committing transaction (the mode row value is the JSON
    // encoding written by putRegistrationMode). A policy change that lands
    // between the pre-check above and this batch makes the insert a no-op, and
    // the whole batch — including code/invite consumption — rolls back.
    const emailDomain = email.slice(email.lastIndexOf('@') + 1)
    statements.push(
      db
        .prepare(
          `INSERT INTO users (
             id, username, role, enabled, password_algorithm, password_iterations,
             password_salt, password_hash, session_version, email, email_normalized,
             email_verified_at, created_at, updated_at
           )
           SELECT ?, ?, 'user', 1, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?
           WHERE (SELECT changes()) = 1
             AND (SELECT value FROM system_settings WHERE key = ?) = ?
             AND ((SELECT count(*) FROM allowed_email_domains) = 0
               OR EXISTS (SELECT 1 FROM allowed_email_domains WHERE domain = ?))
             AND EXISTS (SELECT 1 FROM email_verifications WHERE id = ? AND consumed_at = ?)`,
        )
        .bind(
          userId,
          input.username,
          password.algorithm,
          password.iterations,
          password.salt,
          password.hash,
          email,
          email,
          commitIso,
          commitIso,
          commitIso,
          REGISTRATION_MODE_KEY,
          JSON.stringify(mode),
          emailDomain,
          verification.verification.id,
          commitIso,
        ),
    )
    if (invite) {
      // Guarded by changes() of the user insert above: the redemption is only
      // written when this batch actually created the user. An unconditional
      // insert could attach a redemption to the winning request's user (both
      // racers derive the same next user id) and commit it on the losing side.
      statements.push(
        db
          .prepare(
            `INSERT INTO invite_code_redemptions (code_id, user_id, redeemed_at)
             SELECT ?, ?, ?
             WHERE (SELECT changes()) = 1`,
          )
          .bind(invite.id, userId, commitIso),
      )
    }
    // A skipped insert must roll back OTP and invite consumption too. Trial
    // grants already check changes() in their first statement.
    const trial = await trialSubscriptionStatements(env, userId, commitIso)
    if (trial.length) statements.push(...trial)
    else statements.push(db.prepare(`INSERT INTO system_settings(key,value,updated_at)
      SELECT 'registration_conflict', NULL, '' WHERE changes() <> 1`))
    statements.push(
      db.prepare(`INSERT INTO system_settings(key,value,updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value=MAX(CAST(value AS INTEGER), CAST(excluded.value AS INTEGER)),
          updated_at=excluded.updated_at`).bind(ACCOUNTS_SETTING_KEYS.nextUserId, String(next + 1), commitIso),
      db.prepare(`INSERT INTO system_settings(key,value,updated_at) VALUES (?, '1', ?)
        ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1, updated_at=excluded.updated_at`)
        .bind(ACCOUNTS_SETTING_KEYS.revision, commitIso),
      upsertSettingStatement(db, ACCOUNTS_SETTING_KEYS.updatedAt, commitIso, commitIso),
    )

    try {
      await batch(db, statements)
    } catch (error) {
      // F09: distinguish a policy change at submit time from a bad credential
      // before falling back to the code/invite explanations.
      const currentMode = await getRegistrationMode(db)
      if (currentMode !== mode) {
        if (currentMode === 'closed') throw apiError(403, 'REGISTRATION_CLOSED', '当前未开放注册')
        throw apiError(409, 'REGISTRATION_MODE_CHANGED', '注册模式已变更，请刷新后重试')
      }
      if (!(await isEmailDomainAllowed(db, email))) {
        throw apiError(403, 'EMAIL_DOMAIN_NOT_ALLOWED', '该邮箱域名不在允许注册范围内')
      }
      if (invite) {
        const fresh = await findInviteCodeByCode(db, input.inviteCode as string)
        if (fresh) assertInviteUsable(fresh, commitIso)
      }
      // F12: the losing race on the unique indexes is a non-distinguishing
      // conflict, never a field-specific one.
      if (await findUserByUsername(db, input.username) || await findUserByEmailNormalized(db, email)) {
        throw apiError(409, 'REGISTRATION_CONFLICT', '用户名或邮箱已被注册')
      }
      if (error instanceof Error && /UNIQUE constraint failed: users\.id\b/i.test(error.message)) {
        if (attempt < 3) continue
        throw apiError(409, 'REGISTRATION_CONFLICT', '注册请求冲突，请重试')
      }
      if (error instanceof Error && error.message.includes('NOT NULL constraint failed: system_settings.value')) {
        throw apiError(401, 'INVALID_CODE', '验证码无效')
      }
      throw error
    }

    const created = await findUserById(db, userId)
    if (!created) throw new Error('Registered user could not be read back')
    return created
  }
}
