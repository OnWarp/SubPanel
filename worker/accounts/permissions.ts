import { z } from 'zod'
import { auditStatement } from '../admin/audit.js'
import { apiError } from '../platform/api-error.js'

export const changeUsernameKey = 'profile.change_username'
export const permissionKeys = [
  'share.create', 'knowledge.read', 'app.download', changeUsernameKey,
  'subscription.access', 'subscription.redeem', 'subscription.reset_token',
] as const
const effectSchema = z.enum(['inherit', 'allow', 'deny'])
type Effect = Exclude<z.infer<typeof effectSchema>, 'inherit'>

export const permissionUpdateSchema = z.strictObject({
  version: z.number().int().positive(),
  changes: z.partialRecord(z.enum(permissionKeys), effectSchema)
    .refine(changes => Object.keys(changes).length > 0),
})

const resolutionSql = `SELECT d.effect AS default_effect, o.effect AS override_effect
  FROM permission_defaults d
  LEFT JOIN user_permission_overrides o ON o.permission_key=d.permission_key AND o.user_id=?
  WHERE d.permission_key=?`

export const changeUsernameAllowedSql = `EXISTS (
  SELECT 1 FROM (${resolutionSql}) WHERE COALESCE(override_effect, default_effect)='allow'
)`

export async function canChangeUsername(db: D1Database, userId: string): Promise<boolean> {
  return hasEffectivePermission(db, userId, changeUsernameKey)
}

export async function hasEffectivePermission(db: D1Database, userId: string, key: typeof permissionKeys[number]): Promise<boolean> {
  const result = await db.prepare(`SELECT ${changeUsernameAllowedSql} AS allowed`)
    .bind(userId, key).first<{ allowed: number }>()
  return result?.allowed === 1
}

type PermissionView = {
  permission_key: typeof permissionKeys[number]
  override: 'inherit' | Effect
  default: Effect
  effective: Effect
  source: 'default' | 'override'
}

export async function readUserPermissions(db: D1Database, userId: string): Promise<{
  user_id: string
  version: number
  permissions: PermissionView[]
}> {
  const rows = await db.prepare(`SELECT u.id, COALESCE(v.version, 1) AS version,
      d.permission_key, d.effect AS default_effect, o.effect AS override_effect
    FROM users u
    LEFT JOIN user_permission_versions v ON v.user_id=u.id
    LEFT JOIN permission_defaults d ON d.permission_key IN (${permissionKeys.map(() => '?').join(', ')})
    LEFT JOIN user_permission_overrides o ON o.permission_key=d.permission_key AND o.user_id=u.id
    WHERE u.id=?`).bind(...permissionKeys, userId).all<{
      version: number; permission_key: string | null; default_effect: Effect | null; override_effect: Effect | null
    }>()
  const first = rows.results[0]
  if (!first) throw apiError(404, 'USER_NOT_FOUND', '用户不存在')
  const byKey = new Map(rows.results.map(row => [row.permission_key, row]))
  return {
    user_id: userId,
    version: first.version,
    permissions: permissionKeys.map((permission_key): PermissionView => {
      const row = byKey.get(permission_key)
      const override = row?.override_effect ?? 'inherit'
      const defaultEffect = row?.default_effect ?? 'deny'
      return {
        permission_key,
        override,
        default: defaultEffect,
        effective: override === 'inherit' ? defaultEffect : override,
        source: override === 'inherit' ? 'default' : 'override',
      }
    }),
  }
}

export async function writeUserPermissions(
  db: D1Database,
  userId: string,
  actorId: string,
  { version, changes }: z.infer<typeof permissionUpdateSchema>,
  audit: { source: 'web' | 'mcp', requestId: string, grantId?: string },
) {
  const now = new Date().toISOString()
  const guard = `EXISTS (SELECT 1 FROM users u LEFT JOIN user_permission_versions v ON v.user_id=u.id
    WHERE u.id=? AND COALESCE(v.version, 1)=?)`
  const statements = Object.entries(changes).map(([key, effect]) => effect === 'inherit'
    ? db.prepare(`DELETE FROM user_permission_overrides WHERE user_id=? AND permission_key=? AND ${guard}`)
      .bind(userId, key, userId, version)
    : db.prepare(`INSERT INTO user_permission_overrides(user_id,permission_key,effect,updated_by,updated_at)
      SELECT ?,?,?,?,? WHERE ${guard}
      ON CONFLICT(user_id,permission_key) DO UPDATE SET
        effect=excluded.effect, updated_by=excluded.updated_by, updated_at=excluded.updated_at`)
      .bind(userId, key, effect, actorId, now, userId, version))
  // The version stays fixed through all override writes. The audit follows the guarded bump.
  statements.push(
    db.prepare(`INSERT INTO user_permission_versions(user_id,version) SELECT ?,? WHERE ${guard}
      ON CONFLICT(user_id) DO UPDATE SET version=excluded.version`).bind(userId, version + 1, userId, version),
    auditStatement(db, actorId, 'patch.users.permissions', 'users', userId, {
      version: version + 1,
      changes,
      source: audit.source,
      requestId: audit.requestId,
      ...(audit.grantId ? { grantId: audit.grantId } : {}),
    }, now, true),
  )
  const results = await db.batch(statements)
  if (!results.at(-2)?.meta.changes) {
    await readUserPermissions(db, userId)
    throw apiError(409, 'PERMISSION_VERSION_CONFLICT', '权限已更新，请重新加载')
  }
}

export async function countContentAudience(db: D1Database, key: 'knowledge.read' | 'app.download'): Promise<number> {
  const result = await db.prepare(`SELECT count(*) AS total FROM users u
    LEFT JOIN permission_defaults d ON d.permission_key=?
    LEFT JOIN user_permission_overrides o ON o.permission_key=d.permission_key AND o.user_id=u.id
    WHERE u.enabled=1 AND u.deleted_at IS NULL
      AND (u.role='admin' OR COALESCE(o.effect,d.effect)='allow')`).bind(key).first<{ total: number }>()
  return result?.total ?? 0
}
