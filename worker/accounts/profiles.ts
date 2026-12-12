import { z } from 'zod'
import { apiError } from '../platform/api-error.js'
import { changeUsernameAllowedSql, changeUsernameKey } from './permissions.js'
import { hasOtherActiveAdmin } from './user-mutations.js'

export const displayNameSchema = z.string().trim().max(80).transform(value => value || null).nullable()
export const adminNoteSchema = z.string().trim().max(2000).transform(value => value || null).nullable()

export async function readProfileFields(db: D1Database, userId: string) {
  const row = await db.prepare('SELECT display_name, last_login_at, admin_note FROM users WHERE id=?').bind(userId).first<{
    display_name: string | null; last_login_at: string | null; admin_note: string | null
  }>()
  return {
    display_name: row?.display_name ?? null,
    last_login_at: row?.last_login_at ?? null,
    admin_note: row?.admin_note ?? null,
  }
}

type ProfileUpdate = {
  username?: string
  display_name?: string | null
  admin_note?: string | null
  email?: string
  enabled?: boolean
  role?: 'admin' | 'user'
}

export async function updateD1Profile(
  db: D1Database, userId: string, actorId: string, input: ProfileUpdate, selfService = false,
) {
  const now = new Date().toISOString()
  const guardParams: (string | number | null)[] = [userId]
  let guard = 'id=? AND deleted_at IS NULL'
  if (selfService) {
    guard += ' AND enabled=1'
    if (input.username !== undefined) {
      guard += ` AND ${changeUsernameAllowedSql}`
      guardParams.push(userId, changeUsernameKey)
    }
  }
  // F02: when the write can demote or disable an administrator, the last
  // active administrator (role='admin' AND enabled=1 AND deleted_at IS NULL)
  // is protected inside this same UPDATE statement, so a concurrent
  // disposal of the other admin cannot slip past a read-before-check.
  const writesStatus = input.enabled !== undefined || input.role !== undefined
  if (writesStatus) {
    guard += ` AND NOT (
      role = 'admin'
      AND (COALESCE(?, enabled) = 0 OR COALESCE(?, role) = 'user')
      AND NOT EXISTS (
        SELECT 1 FROM users other
        WHERE other.id <> users.id AND other.role = 'admin' AND other.enabled = 1 AND other.deleted_at IS NULL
      )
    )`
    guardParams.push(input.enabled === undefined ? null : Number(input.enabled), input.role ?? null)
  }

  const assignments = ['updated_at=?']
  const values: (number | string | null)[] = [now]
  for (const key of ['username', 'display_name', 'admin_note'] as const) {
    if (input[key] === undefined) continue
    assignments.push(`${key}=?`)
    values.push(input[key])
  }
  if (input.username !== undefined || input.display_name !== undefined || input.admin_note !== undefined) {
    assignments.push('profile_version=profile_version+1')
  }
  if (input.enabled !== undefined || input.role !== undefined) {
    const enabled = input.enabled === undefined ? null : Number(input.enabled)
    const role = input.role ?? null
    assignments.push('session_version=session_version+CASE WHEN enabled!=COALESCE(?,enabled) OR role!=COALESCE(?,role) THEN 1 ELSE 0 END',
      'enabled=COALESCE(?,enabled)', 'role=COALESCE(?,role)')
    values.push(enabled, role, enabled, role)
  }
  if (input.email !== undefined) {
    assignments.push('email=?', 'email_normalized=?', 'email_verified_at=?')
    values.push(input.email, input.email, now)
  }

  const statements: D1PreparedStatement[] = []
  if (input.username !== undefined) {
    statements.push(db.prepare(`INSERT INTO username_history(user_id,old_username,new_username,changed_by,changed_at)
      SELECT id,username,?,?,? FROM users WHERE ${guard} AND username<>?`)
      .bind(input.username, actorId, now, ...guardParams, input.username))
  }
  const updateIndex = statements.length
  statements.push(db.prepare(`UPDATE users SET ${assignments.join(', ')} WHERE ${guard}`).bind(...values, ...guardParams))
  if (input.email !== undefined) {
    statements.push(
      db.prepare('DELETE FROM email_verifications WHERE user_id IN (SELECT id FROM users WHERE id=? AND deleted_at IS NULL) AND consumed_at IS NULL').bind(userId),
      db.prepare('DELETE FROM email_change_requests WHERE user_id IN (SELECT id FROM users WHERE id=? AND deleted_at IS NULL)').bind(userId),
    )
  }
  let results
  try {
    results = await db.batch(statements)
  } catch (error) {
    if (String(error).includes('UNIQUE constraint failed: users.username')) {
      throw apiError(409, 'USERNAME_TAKEN', '该用户名已被使用')
    }
    if (String(error).includes('UNIQUE constraint failed: users.email_normalized')) {
      throw apiError(409, 'EMAIL_TAKEN', '该邮箱已被使用')
    }
    throw error
  }
  if (!results[updateIndex].meta.changes) {
    if (selfService && input.username !== undefined) {
      throw apiError(403, 'USERNAME_CHANGE_FORBIDDEN', '没有修改用户名的权限')
    }
    if (writesStatus) {
      const target = await db.prepare('SELECT role, deleted_at FROM users WHERE id=?').bind(userId)
        .first<{ role: string, deleted_at: string | null }>()
      if (target && target.role === 'admin' && target.deleted_at === null
        && (input.role === 'user' || input.enabled === false) && !await hasOtherActiveAdmin(db, userId)) {
        throw apiError(409, 'LAST_ADMIN', '不能停用或降级最后一个管理员')
      }
    }
    throw apiError(409, 'PROFILE_UNAVAILABLE', '用户资料暂不可修改')
  }
}
