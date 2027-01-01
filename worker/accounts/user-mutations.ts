import type { AppDatabase } from '../db/db.js'
import type { PasswordHash } from './schema.js'

// Single-row conditional account mutations (security fix F01/F02). Every
// writer here targets exactly one user row, pins the expected session version
// and the required row state in the WHERE clause, and increments the session
// version inside the SQL, so concurrent writers serialize on the row and a
// stale reader can never roll back another account's state. Whole-snapshot
// writes live only in the isolated migration tool (worker/migration).

export const ACTIVE_ADMIN_SQL = `role = 'admin' AND enabled = 1 AND deleted_at IS NULL`

/** True when another active administrator (role=admin, enabled=1, not deleted) exists. */
export async function hasOtherActiveAdmin(db: AppDatabase, targetId: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS found FROM users WHERE id <> ? AND ${ACTIVE_ADMIN_SQL} LIMIT 1`)
    .bind(targetId)
    .first<{ found: number }>()
  return row !== null
}

interface RowWrite {
  userId: string
  expectedSessionVersion: number
  now: string
}

interface PasswordWrite extends RowWrite {
  password: PasswordHash
  /** Require enabled=1 in addition to deleted_at IS NULL. */
  requireEnabled?: boolean
}

// Sets a new password hash and bumps the session version in one conditional
// update. Returns the meta.changes of the statement (1 when applied).
export async function updateUserPasswordRow(db: AppDatabase, write: PasswordWrite) {
  const enabledGuard = write.requireEnabled ? ' AND enabled = 1' : ''
  return db
    .prepare(
      `UPDATE users SET password_algorithm = ?, password_iterations = ?, password_salt = ?, password_hash = ?,
         session_version = session_version + 1, updated_at = ?
       WHERE id = ? AND session_version = ? AND deleted_at IS NULL${enabledGuard}`,
    )
    .bind(
      write.password.algorithm,
      write.password.iterations,
      write.password.salt,
      write.password.hash,
      write.now,
      write.userId,
      write.expectedSessionVersion,
    )
    .run()
}

// Atomic password reset for the password-recovery flow (security fix F06):
// one statement that changes the password hash, bumps the session version and
// only applies when the verification row was consumed by THIS batch (the
// consume statement runs earlier in the same batch, so its write is visible
// here), is still unexpired, and the account still carries the verified email.
// The caller commits consumeVerificationStatement + this statement in one
// batch and decides on this statement's meta.changes.
export function resetPasswordWithVerificationStatement(
  db: AppDatabase,
  write: PasswordWrite & {
    verificationId: number
    consumedAt: string
    emailNormalized: string
  },
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE users SET password_algorithm = ?, password_iterations = ?, password_salt = ?, password_hash = ?,
         session_version = session_version + 1, updated_at = ?
       WHERE id = ? AND session_version = ? AND deleted_at IS NULL AND enabled = 1
         AND email_normalized = ?
         AND EXISTS (
           SELECT 1 FROM email_verifications
           WHERE id = ? AND consumed_at = ? AND expires_at > ?
         )`,
    )
    .bind(
      write.password.algorithm,
      write.password.iterations,
      write.password.salt,
      write.password.hash,
      write.now,
      write.userId,
      write.expectedSessionVersion,
      write.emailNormalized,
      write.verificationId,
      write.consumedAt,
      write.now,
    )
}

// Bumps only the session version (logout-all). Conditional on the same row
// identity, expected version and active state.
export function bumpUserSessionVersionStatement(db: AppDatabase, write: RowWrite & { requireEnabled?: boolean }) {
  const enabledGuard = write.requireEnabled ? ' AND enabled = 1' : ''
  return db
    .prepare(`UPDATE users SET session_version = session_version + 1, updated_at = ?
      WHERE id = ? AND session_version = ? AND deleted_at IS NULL${enabledGuard}`)
    .bind(write.now, write.userId, write.expectedSessionVersion)
}

export function bumpUserSessionVersionRow(db: AppDatabase, write: RowWrite & { requireEnabled?: boolean }) {
  return bumpUserSessionVersionStatement(db, write).run()
}

// Soft-deletes one row. The last active administrator is protected inside the
// same statement: an admin row may only be recycled while another active
// administrator exists.
export async function softDeleteUserRow(db: AppDatabase, write: RowWrite) {
  return db
    .prepare(
      `UPDATE users SET deleted_at = ?, session_version = session_version + 1, updated_at = ?
       WHERE id = ? AND session_version = ? AND deleted_at IS NULL
         AND (role <> 'admin' OR EXISTS (
           SELECT 1 FROM users other
           WHERE other.id <> users.id AND other.role = 'admin' AND other.enabled = 1 AND other.deleted_at IS NULL
         ))`,
    )
    .bind(write.now, write.now, write.userId, write.expectedSessionVersion)
    .run()
}

// Restores one soft-deleted row, bumping the session version so sessions
// issued before the recycle stay revoked.
export async function restoreUserRow(db: AppDatabase, write: RowWrite) {
  return db
    .prepare(`UPDATE users SET deleted_at = NULL, session_version = session_version + 1, updated_at = ?
      WHERE id = ? AND session_version = ? AND deleted_at IS NOT NULL`)
    .bind(write.now, write.userId, write.expectedSessionVersion)
    .run()
}
