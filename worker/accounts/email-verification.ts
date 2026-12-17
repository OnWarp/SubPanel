import { env as workerEnv } from 'cloudflare:workers'
import { batch, queryFirst, type AppDatabase } from '../db/db.js'
import { apiError } from '../platform/api-error.js'
import { fromBase64Url, readCryptoMaterial, toBase64Url } from '../platform/crypto.js'
import { sendEmailVerificationCode } from './email.js'
import { clearWindowHits, reserveWindowHit } from './rate-limit.js'
import { normalizeEmail } from './schema.js'

// Unified email verification codes for every account flow (register, bind
// email, change email, reset password). Codes are 6 digits, live 10 minutes,
// and are stored as HMAC hashes keyed by a secret derived from SESSION_KEY,
// so a database leak does not expose brute-forceable plain SHA-256 hashes of
// a 6-digit space (the batch-4 hardening item). Batch-4 rows hashed with
// plain SHA-256 are not compatible and simply expire within 10 minutes.
export type VerificationPurpose = 'register' | 'bind_email' | 'change_email' | 'reset_password'

export const CODE_TTL_MS = 10 * 60 * 1_000
const RESEND_COOLDOWN_MS = 60 * 1_000
const MAX_CODE_ATTEMPTS = 5
const ATTEMPT_BUCKET = 'email_code_attempt'
const CODE_KEY_INFO = 'subpanel:email-verification-code:v1'

const encoder = new TextEncoder()

interface VerificationRow {
  id: number
  user_id: string | null
  email: string
  email_normalized: string
  purpose: VerificationPurpose
  token_hash: string
  expires_at: string
  consumed_at: string | null
  created_at: string
}

export interface PendingVerification {
  id: number
  userId: string | null
  email: string
  emailNormalized: string
  purpose: VerificationPurpose
  expiresAt: string
  createdAt: string
}

export function generateVerificationCode(): string {
  const value = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000
  return String(value).padStart(6, '0')
}

// Key material resolution: an explicit override (tests), then the
// SESSION_KEY Worker secret, then the session key inside the crypto material
// (env secrets pair or the KV `system:crypto` record). The derived HMAC key
// itself never leaves this module.
let secretOverride: string | null = null

export function setVerificationCodeSecret(secret: string | null): void {
  secretOverride = secret
}

async function resolveSessionKey(): Promise<string> {
  if (secretOverride !== null) return secretOverride
  try {
    const fromEnv = workerEnv.SESSION_KEY?.trim()
    if (fromEnv) return fromEnv
  } catch {
    // Ambient bindings are unavailable outside a Worker request context.
  }
  try {
    const material = await readCryptoMaterial(workerEnv.DATA)
    return material.sessionKey
  } catch {
    // Fall through to the explicit configuration error below.
  }
  throw new Error('Verification code secret is unavailable: set the SESSION_KEY secret or configure crypto material')
}

let derivedKeyCache: { source: string; key: CryptoKey } | null = null

async function deriveCodeKey(sessionKey: string): Promise<CryptoKey> {
  if (derivedKeyCache?.source === sessionKey) return derivedKeyCache.key
  const material = await crypto.subtle.importKey('raw', fromBase64Url(sessionKey), 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode('subpanel'),
      info: encoder.encode(CODE_KEY_INFO),
    },
    material,
    256,
  )
  const key = await crypto.subtle.importKey('raw', bits, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  derivedKeyCache = { source: sessionKey, key }
  return key
}

async function hashVerificationCode(
  purpose: VerificationPurpose,
  emailNormalized: string,
  code: string,
): Promise<string> {
  const key = await deriveCodeKey(await resolveSessionKey())
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`${purpose}:${emailNormalized}:${code}`),
  )
  return toBase64Url(new Uint8Array(signature))
}

// Exported for the registration send-code path, which commits quota
// reservations together with the code row in one batch (security fix F07).
export async function hashVerificationCodeForIssue(
  purpose: VerificationPurpose,
  emailNormalized: string,
  code: string,
): Promise<string> {
  return hashVerificationCode(purpose, emailNormalized, code)
}

const PENDING_COLUMNS =
  'id, user_id, email, email_normalized, purpose, token_hash, expires_at, consumed_at, created_at'

async function latestPendingRow(
  db: AppDatabase,
  purpose: VerificationPurpose,
  where: 'email_normalized' | 'user_id',
  value: string,
): Promise<VerificationRow | null> {
  return queryFirst<VerificationRow>(
    db
      .prepare(
        `SELECT ${PENDING_COLUMNS} FROM email_verifications
         WHERE ${where} = ? AND purpose = ? AND consumed_at IS NULL
         ORDER BY id DESC LIMIT 1`,
      )
      .bind(value, purpose),
  )
}

const toPending = (row: VerificationRow): PendingVerification => ({
  id: row.id,
  userId: row.user_id,
  email: row.email,
  emailNormalized: row.email_normalized,
  purpose: row.purpose,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
})

// Latest unconsumed verification for a purpose, addressed by mailbox or by
// account. Routes use it to report precise states (no pending code, expired)
// that the boolean verify contract intentionally collapses.
export async function findPendingVerification(
  db: AppDatabase,
  input: { purpose: VerificationPurpose; email?: string; userId?: string },
): Promise<PendingVerification | null> {
  if (input.email !== undefined) {
    const row = await latestPendingRow(db, input.purpose, 'email_normalized', normalizeEmail(input.email))
    return row ? toPending(row) : null
  }
  if (input.userId !== undefined) {
    const row = await latestPendingRow(db, input.purpose, 'user_id', input.userId)
    return row ? toPending(row) : null
  }
  throw new Error('findPendingVerification requires an email or a userId')
}

// Statement group that issues a code atomically (security fix F07/F09). Two
// DELETEs precede the INSERT, and together they keep one pending row per
// (mailbox, purpose), which the verify paths rely on:
//   1. foreign-purpose rows for the same mailbox are always cleared — a live
//      register code must never be read back as the pending reset_password
//      code, where latestPendingRow would hand it to the verifier and block the
//      new issue behind its cooldown;
//   2. same-purpose rows are cleared only when expired, past the resend
//      cooldown, or attempt-locked (security fix N03), so the resend cooldown
//      still applies to a re-issue of the same purpose.
// The INSERT lands only when no freshly-issued same-purpose code survives those
// DELETEs, and the cooldown check and the write are one commit point, so
// concurrent re-issues cannot both land. The insert is the last statement of the
// returned array; meta.changes !== 1 on it means the cooldown blocked the issue.
export function issueVerificationStatements(
  db: AppDatabase,
  input: {
    email: string
    purpose: VerificationPurpose
    userId?: string
    code: string
    tokenHash: string
    expiresAt: string
    nowIso: string
  },
): { statements: D1PreparedStatement[]; insertIndex: number } {
  // Stored rows are written with normalizeEmail; comparing a raw address would
  // never match them, so the cooldown and the DELETE scopes are bound to the
  // same normalized value the row carries.
  const email = normalizeEmail(input.email)
  const cooldownCutoffIso = new Date(Date.parse(input.nowIso) - RESEND_COOLDOWN_MS).toISOString()
  // A row whose attempt budget is exhausted (N03) is superseded on resend.
  // The locked rows are deleted FIRST (while their attempt counters still
  // exist), then the orphaned counters are removed — SQLite may reuse the row
  // id after the DELETE, and a stale counter would lock the fresh code too.
  const lockedCondition = `EXISTS (
    SELECT 1 FROM rate_limits r
    WHERE r.bucket = ? AND r.subject = CAST(email_verifications.id AS TEXT)
      AND r.window_start = CAST(strftime('%s', email_verifications.created_at) AS INTEGER)
      AND r.count >= ?
  )`
  const statements = [
    db
      .prepare(
        `DELETE FROM email_verifications
         WHERE email_normalized = ? AND purpose <> ? AND consumed_at IS NULL`,
      )
      .bind(email, input.purpose),
    db
      .prepare(
        `DELETE FROM email_verifications
         WHERE email_normalized = ? AND purpose = ? AND consumed_at IS NULL
           AND (expires_at <= ? OR created_at <= ? OR ${lockedCondition})`,
      )
      .bind(email, input.purpose, input.nowIso, cooldownCutoffIso, ATTEMPT_BUCKET, MAX_CODE_ATTEMPTS),
    db
      .prepare(
        `DELETE FROM rate_limits
         WHERE bucket = ? AND subject NOT IN (SELECT CAST(id AS TEXT) FROM email_verifications)`,
      )
      .bind(ATTEMPT_BUCKET),
    db
      .prepare(
        `INSERT INTO email_verifications (user_id, email, email_normalized, purpose, token_hash, expires_at, consumed_at, created_at)
         SELECT ?, ?, ?, ?, ?, ?, NULL, ?
         WHERE NOT EXISTS (
           SELECT 1 FROM email_verifications
           WHERE email_normalized = ? AND purpose = ? AND consumed_at IS NULL
             AND expires_at > ? AND created_at > ?
         )`,
      )
      .bind(
        input.userId ?? null, input.email, email, input.purpose, input.tokenHash, input.expiresAt, input.nowIso,
        email, input.purpose, input.nowIso, cooldownCutoffIso,
      ),
  ]
  return { statements, insertIndex: 3 }
}

export async function issueVerificationCode(
  db: AppDatabase,
  input: { email: string; purpose: VerificationPurpose; userId?: string },
  options?: { before?: D1PreparedStatement[] },
): Promise<{ expiresAt: string }> {
  const email = normalizeEmail(input.email)
  const now = new Date()
  const nowIso = now.toISOString()
  const code = generateVerificationCode()
  const expiresAt = new Date(now.getTime() + CODE_TTL_MS).toISOString()
  const tokenHash = await hashVerificationCode(input.purpose, email, code)
  // Resend cooldown lives inside the same batch as the insert (see
  // issueVerificationStatements), so the check and the write cannot race.
  const issuance = issueVerificationStatements(db, {
    email, purpose: input.purpose, userId: input.userId, code, tokenHash, expiresAt, nowIso,
  })
  const before = options?.before ?? []
  const results = await batch(db, [...before, ...issuance.statements])
  if (results[before.length + issuance.insertIndex].meta.changes !== 1) {
    throw apiError(429, 'CODE_TOO_SOON', '验证码发送过于频繁，请稍后再试')
  }

  let username: string | undefined
  if (input.userId !== undefined) {
    const owner = await queryFirst<{ username: string }>(
      db.prepare('SELECT username FROM users WHERE id = ?').bind(input.userId),
    )
    username = owner?.username
  }
  try {
    const delivery = await sendEmailVerificationCode({ to: email, code, purpose: input.purpose, username })
    // A code that never left the building must not look issued: without this
    // the recipient is told to check a mailbox that stays empty and the
    // resend cooldown then blocks the retry.
    if (!delivery.ok) throw apiError(503, 'MAIL_UNAVAILABLE', '邮件服务暂不可用，请联系管理员')
  } catch (error) {
    // F07: if the mail never went out, remove the just-issued row again so
    // the resend cooldown does not block the recipient after a send failure.
    await db
      .prepare('DELETE FROM email_verifications WHERE email_normalized = ? AND purpose = ? AND consumed_at IS NULL AND created_at = ?')
      .bind(email, input.purpose, nowIso)
      .run()
    throw error
  }
  return { expiresAt }
}

export type VerifyPendingResult =
  | { ok: true; verification: PendingVerification }
  | { ok: false; reason: 'none' | 'expired' | 'locked' | 'mismatch' }

// Same locating, expiry and attempt accounting as verifyVerificationCode,
// but a matching code is NOT consumed: the caller folds consumption into
// its own atomic write via consumeVerificationStatement (registration
// commits code consumption together with account creation and invite
// redemption). Lockout is reported as a result instead of the 429 that
// verifyVerificationCode throws, so the caller can map it onto its own
// error surface.
export async function verifyPendingVerification(
  db: AppDatabase,
  input: { email: string; purpose: VerificationPurpose; code: string },
): Promise<VerifyPendingResult> {
  const email = normalizeEmail(input.email)
  const now = new Date()
  const row = await latestPendingRow(db, input.purpose, 'email_normalized', email)
  if (!row) return { ok: false, reason: 'none' }
  if (Date.parse(row.expires_at) <= now.getTime()) return { ok: false, reason: 'expired' }

  // Attempts are counted on the shared rate_limits table, keyed by the
  // verification row with its creation time as the fixed window start (the
  // batch-4 scheme). The count is reserved atomically before the code is
  // compared (security fix F10): the conditional upsert fails once the window
  // is exhausted, so concurrent verifiers cannot all slip under the limit.
  // Reaching the limit locks the code: even a correct code is then refused
  // so the caller can ask for a fresh one.
  const windowStart = Math.floor(Date.parse(row.created_at) / 1_000)
  const windowEnd = Math.floor(Date.parse(row.expires_at) / 1_000)
  // F10: strict — a missing rate_limits table is a monitorable failure, never a
  // silent fail-open on the code attempt budget.
  const reserved = await reserveWindowHit(db, ATTEMPT_BUCKET, String(row.id), windowStart, windowEnd, MAX_CODE_ATTEMPTS, { strict: true })
  if (!reserved) return { ok: false, reason: 'locked' }
  if ((await hashVerificationCode(input.purpose, email, input.code)) !== row.token_hash) {
    return { ok: false, reason: 'mismatch' }
  }
  return { ok: true, verification: toPending(row) }
}

// Statement that consumes a verified row; include it in the caller's batch
// so consumption shares the caller's transaction. The expiry is re-checked at
// submit time (security fix F09): a code that expired between verification and
// the committing batch can no longer be consumed.
export function consumeVerificationStatement(
  db: AppDatabase,
  id: number,
  now: string,
): D1PreparedStatement {
  return db
    .prepare('UPDATE email_verifications SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND expires_at > ?')
    .bind(now, id, now)
}

export async function verifyVerificationCode(
  db: AppDatabase,
  input: { email: string; purpose: VerificationPurpose; code: string },
): Promise<boolean> {
  const result = await verifyPendingVerification(db, input)
  if (!result.ok) {
    if (result.reason === 'locked') {
      throw apiError(429, 'TOO_MANY_ATTEMPTS', '验证码尝试次数过多，请重新获取')
    }
    return false
  }
  await db
    .prepare('UPDATE email_verifications SET consumed_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), result.verification.id)
    .run()
  await clearWindowHits(db, ATTEMPT_BUCKET, String(result.verification.id))
  return true
}
