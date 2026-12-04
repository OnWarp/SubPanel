import { DAY_MS, expiringPlanInstances } from '../plans/expiry-window.js'
import { batch, queryFirst, type AppDatabase } from '../db/db.js'
import {
  ACCOUNTS_D1_READY_KEY,
  ACCOUNTS_SETTING_KEYS,
  deleteSettings,
  readSettingMap,
  upsertSettingStatement,
} from '../db/module-switch.js'
import {
  accountsSnapshotSchema,
  emptyAccountsSnapshot,
  type AccountUser,
  type AccountsSnapshot,
  type User,
} from './schema.js'

interface UserRow {
  id: string
  username: string
  role: 'admin' | 'user'
  enabled: number
  password_algorithm: string
  password_iterations: number
  password_salt: string
  password_hash: string
  session_version: number
  email: string | null
  email_normalized: string | null
  email_verified_at: string | null
  deleted_at: string | null
  created_at: string
  updated_at: string
}

const rowToAccountUser = (row: UserRow): AccountUser => ({
  id: row.id,
  username: row.username,
  role: row.role,
  enabled: row.enabled === 1,
  password: {
    algorithm: 'PBKDF2-SHA-256',
    iterations: row.password_iterations,
    salt: row.password_salt,
    hash: row.password_hash,
  },
  sessionVersion: row.session_version,
  deletedAt: row.deleted_at,
  email: row.email,
  emailNormalized: row.email_normalized,
  emailVerifiedAt: row.email_verified_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

const rowToUser = (row: UserRow): User => {
  const { email: _email, emailNormalized: _n, emailVerifiedAt: _v, ...user } = rowToAccountUser(row)
  return user
}

const USER_COLUMNS =
  'id, username, role, enabled, password_algorithm, password_iterations, password_salt, password_hash, session_version, email, email_normalized, email_verified_at, deleted_at, created_at, updated_at'

async function findUserWhere(db: AppDatabase, where: string, value: string): Promise<AccountUser | null> {
  const row = await queryFirst<UserRow>(db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE ${where} = ?`).bind(value))
  return row ? rowToAccountUser(row) : null
}

export async function findUserById(db: AppDatabase, id: string): Promise<AccountUser | null> {
  return findUserWhere(db, 'id', id)
}

export async function findUserByUsername(db: AppDatabase, username: string): Promise<AccountUser | null> {
  return findUserWhere(db, 'username', username)
}

export async function findUserByEmailNormalized(
  db: AppDatabase,
  emailNormalized: string,
): Promise<AccountUser | null> {
  return findUserWhere(db, 'email_normalized', emailNormalized)
}

// Bootstrap only needs to know whether any administrator exists. Answering
// that with a single-row probe keeps every page load off the full user scan
// (readAccountsFromD1 reads and validates every row, password hashes
// included). No deleted filter: the old snapshot check counted soft-deleted
// administrators too, and this preserves that meaning exactly.
export async function hasAdminUser(db: AppDatabase): Promise<boolean> {
  const row = await queryFirst<{ found: number }>(
    db.prepare('SELECT 1 AS found FROM users WHERE role = ? LIMIT 1').bind('admin'),
  )
  return row !== null
}

export async function readAccountsFromD1(db: AppDatabase): Promise<AccountsSnapshot> {
  const settings = await readSettingMap(db, Object.values(ACCOUNTS_SETTING_KEYS))
  const listed = await db
    .prepare(`SELECT ${USER_COLUMNS} FROM users ORDER BY CAST(substr(id, 5) AS INTEGER) ASC`)
    .all<UserRow>()
  const users = listed.results.map(rowToUser)
  const revision = settings.get(ACCOUNTS_SETTING_KEYS.revision)
  if (users.length === 0 && revision === undefined) return emptyAccountsSnapshot()

  const maxUserId = users.reduce((max, user) => Math.max(max, Number(user.id.slice('usr_'.length))), 0)
  const storedNext = settings.get(ACCOUNTS_SETTING_KEYS.nextUserId)
  const storedUpdatedAt = settings.get(ACCOUNTS_SETTING_KEYS.updatedAt)
  const snapshot = {
    schemaVersion: 1 as const,
    revision: typeof revision === 'number' ? revision : 0,
    updatedAt: typeof storedUpdatedAt === 'string' ? storedUpdatedAt : '1970-01-01T00:00:00.000Z',
    nextUserId: typeof storedNext === 'number' ? storedNext : maxUserId + 1,
    users,
  }
  try {
    return accountsSnapshotSchema.parse(snapshot)
  } catch {
    throw new Error('Accounts snapshot is corrupt')
  }
}

// Per-entity persistence for a whole snapshot: upsert each user row and
// delete rows the snapshot no longer contains. The email columns are NOT
// part of the snapshot shape, so upserts deliberately leave them untouched;
// only dedicated email writes update them. Existing usernames change through
// the profile history batch, so a stale snapshot cannot revert a rename.
export async function persistAccountsSnapshot(db: AppDatabase, snapshot: AccountsSnapshot): Promise<void> {
  const statements: D1PreparedStatement[] = []
  for (const user of snapshot.users) {
    statements.push(
      db.prepare(
        `INSERT INTO users (
           id, username, role, enabled, password_algorithm, password_iterations,
           password_salt, password_hash, session_version, deleted_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           role = excluded.role,
           enabled = excluded.enabled,
           password_algorithm = excluded.password_algorithm,
           password_iterations = excluded.password_iterations,
           password_salt = excluded.password_salt,
           password_hash = excluded.password_hash,
           session_version = MAX(users.session_version, excluded.session_version),
           deleted_at = excluded.deleted_at,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at`,
      ).bind(
        user.id,
        user.username,
        user.role,
        user.enabled ? 1 : 0,
        user.password.algorithm,
        user.password.iterations,
        user.password.salt,
        user.password.hash,
        user.sessionVersion,
        user.deletedAt,
        user.createdAt,
        user.updatedAt,
      ),
    )
  }
  if (snapshot.users.length > 0) {
    const placeholders = snapshot.users.map(() => '?').join(', ')
    statements.push(
      db.prepare(`DELETE FROM users WHERE id NOT IN (${placeholders})`).bind(...snapshot.users.map((user) => user.id)),
    )
  } else {
    statements.push(db.prepare('DELETE FROM users'))
  }
  statements.push(
    upsertSettingStatement(db, ACCOUNTS_SETTING_KEYS.schemaVersion, snapshot.schemaVersion, snapshot.updatedAt),
    upsertSettingStatement(db, ACCOUNTS_SETTING_KEYS.revision, snapshot.revision, snapshot.updatedAt),
    upsertSettingStatement(db, ACCOUNTS_SETTING_KEYS.updatedAt, snapshot.updatedAt, snapshot.updatedAt),
    upsertSettingStatement(db, ACCOUNTS_SETTING_KEYS.nextUserId, snapshot.nextUserId, snapshot.updatedAt),
  )
  await batch(db, statements)
}

export async function setUserEmail(
  db: AppDatabase,
  userId: string,
  fields: { email: string; emailNormalized: string; emailVerifiedAt: string },
  now: string,
): Promise<void> {
  await db
    .prepare('UPDATE users SET email = ?, email_normalized = ?, email_verified_at = ?, updated_at = ? WHERE id = ?')
    .bind(fields.email, fields.emailNormalized, fields.emailVerifiedAt, now, userId)
    .run()
}

export async function clearAccountsStorage(db: AppDatabase): Promise<void> {
  await batch(db, [
    db.prepare('DELETE FROM users'),
    db.prepare('DELETE FROM email_verifications'),
    db.prepare('DELETE FROM email_change_requests'),
    db.prepare('DELETE FROM rate_limits'),
  ])
  await deleteSettings(db, [...Object.values(ACCOUNTS_SETTING_KEYS), ACCOUNTS_D1_READY_KEY])
}

// ---------------------------------------------------------------------------
// Admin user management (batch 8). The list query aggregates subscription
// counts with a single LEFT JOIN so a page never degrades into N+1 lookups.
// ---------------------------------------------------------------------------

export interface AdminUserFilters {
  query: string | null
  allowedIds?: readonly string[]
  searchEmail?: boolean
  role: 'admin' | 'user' | null
  enabled: boolean | null
  deleted: 'active' | 'only' | 'all'
  /** Same 7-day window as the overview expiring count. Read filter only. */
  expirySoon: boolean
  planExpiryDays?: 1 | 7
}

export type AdminUser = AccountUser & { subscriptionCount: number; expiringPlans?: ExpiringPlan[] }

type ExpiringPlan = { id: string; name: string; expiresAt: number }

interface AdminUserRow extends UserRow {
  subscription_count: number
  expiring_plans: string | null
}

const expiringPlansCte = `WITH expiring_plans AS (${expiringPlanInstances})`

function adminUserWhere(filters: AdminUserFilters, now = Date.now()): { clause: string, binds: Array<string | number> } {
  const clauses: string[] = []
  const binds: Array<string | number> = []
  if (filters.deleted === 'active') clauses.push('u.deleted_at IS NULL')
  if (filters.deleted === 'only') clauses.push('u.deleted_at IS NOT NULL')
  if (filters.role !== null) {
    clauses.push('u.role = ?')
    binds.push(filters.role)
  }
  if (filters.enabled !== null) {
    clauses.push('u.enabled = ?')
    binds.push(filters.enabled ? 1 : 0)
  }
  if (filters.allowedIds) {
    clauses.push('u.id IN (SELECT value FROM json_each(?))')
    binds.push(JSON.stringify(filters.allowedIds))
  }
  if (filters.query !== null && filters.query !== '') {
    if (filters.searchEmail === false) {
      clauses.push('instr(lower(u.username), ?) > 0')
      binds.push(filters.query)
    } else {
      clauses.push("(instr(lower(u.username), ?) > 0 OR instr(lower(coalesce(u.email, '')), ?) > 0)")
      binds.push(filters.query, filters.query)
    }
  }
  if (filters.expirySoon) {
    const end = now + 7 * 86_400_000
    clauses.push(`u.enabled = 1 AND u.id IN (
      SELECT w.user_id FROM (
        SELECT b.user_id, CASE WHEN count(*) = count(b.expires_at) THEN max(b.expires_at) END AS expires_at
        FROM user_plans b
        JOIN plan_definitions p ON p.id = b.plan_id
        WHERE b.status = 'active' AND p.enabled = 1 AND p.archived_at IS NULL
          AND (p.owner_user_id IS NULL OR p.owner_user_id = b.user_id)
          AND b.starts_at <= ? AND (b.expires_at IS NULL OR b.expires_at > ?)
        GROUP BY b.user_id
      ) w
      WHERE w.expires_at IS NOT NULL AND w.expires_at <= ?
    )`)
    binds.push(now, now, end)
  }
  if (filters.planExpiryDays) {
    clauses.push(`u.enabled=1 AND u.id IN (SELECT user_id FROM expiring_plans)`)
    binds.unshift(now, now, now + filters.planExpiryDays * DAY_MS)
  }
  return { clause: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', binds }
}

export async function listAdminUsers(
  db: AppDatabase,
  filters: AdminUserFilters,
  limit: number,
  offset: number,
  afterId?: string,
): Promise<AdminUser[]> {
  const { clause, binds } = adminUserWhere(filters)
  const orderKey = 'CAST(substr(u.id, 5) AS INTEGER)'
  const where = afterId === undefined ? clause
    : `${clause ? clause + ' AND' : 'WHERE'} (${orderKey}, u.id) > (CAST(substr(?, 5) AS INTEGER), ?)`
  if (afterId !== undefined) binds.push(afterId, afterId)
  const expiryCte = filters.planExpiryDays ? expiringPlansCte : ''
  const expiryProjection = filters.planExpiryDays ? `(SELECT json_group_array(json_object(
    'id', id, 'name', name, 'expiresAt', expires_at))
    FROM (SELECT id, name, expires_at FROM expiring_plans WHERE user_id=u.id ORDER BY expires_at, id))` : 'NULL'
  const listed = await db
    .prepare(
      `${expiryCte} SELECT ${USER_COLUMNS.split(', ').map((column) => `u.${column}`).join(', ')}, COUNT(b.id) AS subscription_count, ${expiryProjection} AS expiring_plans
       FROM users u
       LEFT JOIN user_plans b ON b.user_id = u.id AND b.status = 'active'
         AND EXISTS (SELECT 1 FROM plan_definitions p WHERE p.id=b.plan_id
           AND (p.owner_user_id IS NULL OR p.owner_user_id=u.id))
       ${where}
       GROUP BY u.id
       ORDER BY ${orderKey} ASC, u.id ASC
       LIMIT ? OFFSET ?`,
    )
    .bind(...binds, limit, offset)
    .all<AdminUserRow>()
  return listed.results.map((row) => ({ ...rowToAccountUser(row), subscriptionCount: Number(row.subscription_count),
    ...(row.expiring_plans === null ? {} : { expiringPlans: JSON.parse(row.expiring_plans) as ExpiringPlan[] }),
  }))
}

export async function countAdminUsers(db: AppDatabase, filters: AdminUserFilters): Promise<number> {
  const { clause, binds } = adminUserWhere(filters)
  const row = await queryFirst<{ count: number }>(
    db.prepare(`${filters.planExpiryDays ? expiringPlansCte : ''} SELECT COUNT(*) AS count FROM users u ${clause}`).bind(...binds),
  )
  return Number(row?.count ?? 0)
}

export interface AdminUserSubscription {
  id: string
  planId: string | null
  planName: string | null
  trafficGb: number
  speedLimitMbps: number
  deviceLimit: number
  name: string
  tokenPrefix: string
  enabled: boolean
  defaultClient: string
  revision: number
  startsAt: number | null
  expiresAt: number | null
  groupIds: string[]
  createdAt: string
  updatedAt: string
}

export interface AdminInvitationRedemption {
  id: number
  invitationId: string
  invitationUsername: string
  redeemedAt: string
}

export async function listAdminUserRedemptions(db: AppDatabase, userId: string): Promise<AdminInvitationRedemption[]> {
  const listed = await db
    .prepare(
      `SELECT r.id AS id, r.invitation_id AS invitation_id, r.redeemed_at AS redeemed_at, i.username AS invitation_username
       FROM invitation_redemptions r
       JOIN invitations i ON i.id = r.invitation_id
       WHERE r.user_id = ?
       ORDER BY r.id ASC`,
    )
    .bind(userId)
    .all<{ id: number, invitation_id: string, redeemed_at: string, invitation_username: string }>()
  return listed.results.map((row) => ({
    id: row.id,
    invitationId: row.invitation_id,
    invitationUsername: row.invitation_username,
    redeemedAt: row.redeemed_at,
  }))
}

// Permanent deletion, ordered so no foreign key is ever violated mid-batch:
// shares reference both the user and their subscriptions with RESTRICT, so
// they go first; subscriptions (RESTRICT from users) precede the user row;
// redemptions reference both users and the user's own invitations; the
// CASCADE tables (email_verifications, email_change_requests) are deleted
// explicitly anyway so the batch does not depend on FK enforcement being on.
export function preparePurgeUserFromD1(
  db: AppDatabase,
  user: { id: string, username: string, emailNormalized: string | null },
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [
    db.prepare(`DELETE FROM legacy_subscription_routes WHERE (target_scope='aggregate' AND target_id=?)
      OR (target_scope='package' AND target_id IN (SELECT id FROM user_plans WHERE user_id=?))`).bind(user.id, user.id),
    db.prepare('DELETE FROM redemptions WHERE user_id=?').bind(user.id),
    db.prepare('DELETE FROM subscription_tokens WHERE user_id=?').bind(user.id),
    db.prepare('DELETE FROM user_plans WHERE user_id=?').bind(user.id),
    db.prepare('DELETE FROM redeem_codes WHERE plan_id IN (SELECT id FROM plan_definitions WHERE owner_user_id=?)').bind(user.id),
    db.prepare('DELETE FROM plan_definitions WHERE owner_user_id=?').bind(user.id),
    db.prepare('DELETE FROM user_binding_requests WHERE user_id=?').bind(user.id),
    db.prepare('DELETE FROM shares WHERE owner_user_id = ?').bind(user.id),
    db.prepare(
      `DELETE FROM invitation_redemptions
       WHERE user_id = ?
          OR invitation_id IN (SELECT id FROM invitations WHERE user_id = ?)`,
    ).bind(user.id, user.id),
    db.prepare('DELETE FROM invitations WHERE user_id = ?').bind(user.id),
    // Keep invite_codes.used_count intact when removing the account's redemption record.
    db.prepare('DELETE FROM invite_code_redemptions WHERE user_id = ?').bind(user.id),
    db.prepare('DELETE FROM email_verifications WHERE user_id = ?').bind(user.id),
    db.prepare('DELETE FROM email_change_requests WHERE user_id = ?').bind(user.id),
    // Replies reference their author; own tickets are removed next and their
    // replies cascade, so deleting author replies first keeps every FK happy.
    db.prepare('DELETE FROM ticket_replies WHERE author_id = ?').bind(user.id),
    db.prepare('DELETE FROM tickets WHERE user_id = ?').bind(user.id),
  ]
  const subjects = [user.username, user.emailNormalized].filter((value): value is string => value !== null && value !== '')
  if (subjects.length > 0) {
    const placeholders = subjects.map(() => '?').join(', ')
    statements.push(
      db.prepare(`DELETE FROM rate_limits WHERE subject IN (${placeholders})`).bind(...subjects),
    )
  }
  statements.push(db.prepare('DELETE FROM users WHERE id = ?').bind(user.id))
  return statements
}

export async function purgeUserFromD1(
  db: AppDatabase,
  user: Parameters<typeof preparePurgeUserFromD1>[1],
): Promise<void> {
  await batch(db, preparePurgeUserFromD1(db, user))
}
