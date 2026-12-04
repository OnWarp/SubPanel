import type { ActivityRecorder } from '../activity/events.js'
import { auditStatement } from '../admin/audit.js'
import type { DataEnv } from '../db/module-switch.js'
import { subscriptionNotFound } from '../delivery/user-access.js'
import { ApiError, apiError } from '../platform/api-error.js'
import { mutateInstance, requireInBatch } from './service.js'

export type RevokeTarget = { id: string; version: number; userId: string; status: string }

export async function freezeRevokeTargets(db: D1Database, instanceIds: string[], userScope: 'all' | readonly string[]) {
  const ids = [...new Set(instanceIds)]
  if (!ids.length || ids.length > 100) throw apiError(400, 'INVALID_INPUT', '每批最多选择 100 个实例')
  const { results } = await db.prepare(`SELECT id, version, user_id AS userId, status FROM user_plans
    WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`).bind(JSON.stringify(ids)).all<RevokeTarget>()
  if (results.length !== ids.length) throw apiError(400, 'INVALID_INPUT', '部分套餐实例不存在')
  if (userScope !== 'all' && results.some(row => !userScope.includes(row.userId))) {
    throw apiError(404, 'OBJECT_NOT_FOUND', '对象不存在')
  }
  return results
}

export function revokeSnapshotSql(count: number) {
  return Array.from({ length: count }, () =>
    'EXISTS (SELECT 1 FROM user_plans WHERE id=? AND version=? AND user_id=? AND status=?)').join(' AND ')
}

export function revokeSnapshotBinds(targets: RevokeTarget[]) {
  return targets.flatMap(target => [target.id, target.version, target.userId, target.status])
}

export async function queueBatchRevoke(db: D1Database, actor: string, targets: RevokeTarget[],
  options: { grantId?: string | null; auditDetail: Record<string, unknown>; statements?: D1PreparedStatement[] }) {
  const now = Date.now()
  const id = crypto.randomUUID()
  const snapshot = JSON.stringify(targets)
  await db.batch([
    ...(options.statements ?? []),
    db.prepare(`INSERT INTO mcp_plan_tasks (id, grant_id, actor_id, kind, state, snapshot_json, created_at)
      VALUES (?, ?, ?, 'batch_revoke', 'queued', ?, ?)`).bind(id, options.grantId || null, actor, snapshot, now),
    db.prepare(`INSERT INTO mcp_plan_task_items (task_id, instance_id, user_id, version, state)
      SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.userId'), json_extract(value, '$.version'), 'queued'
      FROM json_each(?)`).bind(id, snapshot),
    auditStatement(db, actor, 'plan.instance.batch_revoke', 'plan_task', id, { ...options.auditDetail, count: targets.length }),
  ])
  return { taskId: id, state: 'queued' as const, count: targets.length }
}

type TaskRow = { id: string; state: string; actor_id: string; grant_id: string | null }

async function ownedTask(db: D1Database, taskId: string, actor: string, grantId = '') {
  const task = await db.prepare('SELECT id, state, actor_id, grant_id FROM mcp_plan_tasks WHERE id=? AND kind=\'batch_revoke\'')
    .bind(taskId).first<TaskRow>()
  if (!task || task.actor_id !== actor || (grantId && task.grant_id && task.grant_id !== grantId)) throw subscriptionNotFound()
  return task
}

export async function readBatchRevoke(db: D1Database, taskId: string, actor: string, grantId = '', limit = 50, cursor = '') {
  const task = await ownedTask(db, taskId, actor, grantId)
  const [counts, items] = await db.batch([
    db.prepare(`SELECT state, count(*) AS count FROM mcp_plan_task_items WHERE task_id=? GROUP BY state`).bind(task.id),
    db.prepare(`SELECT instance_id, user_id, version, state, error_code, finished_at FROM mcp_plan_task_items
      WHERE task_id=? AND instance_id>? ORDER BY instance_id LIMIT ?`).bind(task.id, cursor, limit + 1),
  ])
  const rows = items.results as { instance_id: string }[]
  return {
    taskId: task.id,
    state: task.state,
    counts: Object.assign({ queued: 0, success: 0, failed: 0, cancelled: 0 },
      Object.fromEntries((counts.results as { state: string; count: number }[]).map(row => [row.state, row.count]))),
    items: rows.slice(0, limit),
    nextCursor: rows.length > limit ? rows[limit - 1].instance_id : null,
  }
}

export async function cancelBatchRevoke(db: D1Database, taskId: string, actor: string, requestId: string, source: 'web' | 'mcp', grantId = '') {
  const task = await ownedTask(db, taskId, actor, grantId)
  const now = Date.now()
  await db.batch([
    db.prepare(`UPDATE mcp_plan_task_items SET state='cancelled', finished_at=?
      WHERE task_id=? AND state='queued' AND EXISTS (
        SELECT 1 FROM mcp_plan_tasks WHERE id=? AND state IN ('queued', 'running')
      )`).bind(now, task.id, task.id),
    db.prepare(`UPDATE mcp_plan_tasks SET state='cancelled' WHERE id=? AND state IN ('queued', 'running')
      AND NOT EXISTS (SELECT 1 FROM mcp_plan_task_items WHERE task_id=? AND state='queued')`).bind(task.id, task.id),
    auditStatement(db, actor, 'plan.instance.batch_revoke_cancel', 'plan_task', task.id,
      { source, requestId, ...(grantId ? { grantId } : {}) }, new Date(now).toISOString(), true),
  ])
  return readBatchRevoke(db, task.id, actor, grantId, 50, '')
}

async function grantStillAllows(db: D1Database, grantId: string) {
  const grant = await db.prepare(`SELECT permissions, resource_scope, revoked_at, paused_at, expires_at
    FROM mcp_grants WHERE id=?`).bind(grantId).first<{
      permissions: string; resource_scope: string; revoked_at: number | null; paused_at: number | null; expires_at: number
    }>()
  if (!grant || grant.revoked_at !== null || grant.paused_at !== null || grant.expires_at <= Date.now()) return null
  try {
    const permissions = JSON.parse(grant.permissions) as string[]
    const scope = JSON.parse(grant.resource_scope) as { users?: 'all' | string[] }
    if (!permissions.includes('user_plans.batch_revoke')) return null
    return scope.users === 'all' || Array.isArray(scope.users) ? scope.users : null
  } catch {
    return null
  }
}

async function finishItem(db: D1Database, taskId: string, instanceId: string, state: 'success' | 'failed' | 'cancelled', errorCode: string | null) {
  const now = Date.now()
  await db.prepare(`UPDATE mcp_plan_task_items SET state=?, error_code=?, finished_at=?
    WHERE task_id=? AND instance_id=? AND state='queued'`).bind(state, errorCode, now, taskId, instanceId).run()
}

export async function runPlanRevokes(env: DataEnv, record?: ActivityRecorder) {
  const db = env.DB
  if (!await db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='mcp_plan_tasks'").first()) return
  await db.prepare(`UPDATE mcp_plan_tasks SET state='running' WHERE id=(
    SELECT id FROM mcp_plan_tasks WHERE state='queued' AND kind='batch_revoke' ORDER BY created_at, id LIMIT 1
  ) AND NOT EXISTS (SELECT 1 FROM mcp_plan_tasks WHERE state='running')`).run()
  const task = await db.prepare(`SELECT id, actor_id, grant_id FROM mcp_plan_tasks
    WHERE state='running' AND kind='batch_revoke' LIMIT 1`).first<{ id: string; actor_id: string; grant_id: string | null }>()
  if (!task) return
  const scope = task.grant_id ? await grantStillAllows(db, task.grant_id) : 'all' as const
  if (scope === null) {
    const now = Date.now()
    await db.batch([
      db.prepare(`UPDATE mcp_plan_task_items SET state='cancelled', finished_at=? WHERE task_id=? AND state='queued'`).bind(now, task.id),
      db.prepare(`UPDATE mcp_plan_tasks SET state='cancelled' WHERE id=? AND state='running'`).bind(task.id),
      auditStatement(db, task.actor_id, 'plan.instance.batch_revoke_cancel', 'plan_task', task.id,
        { source: 'mcp', grantId: task.grant_id, reason: 'grant' }),
    ])
    return
  }
  const { results } = await db.prepare(`SELECT instance_id, user_id, version FROM mcp_plan_task_items
    WHERE task_id=? AND state='queued' ORDER BY instance_id LIMIT 10`).bind(task.id).all<{
      instance_id: string; user_id: string; version: number
    }>()
  for (const item of results) {
    if (scope !== 'all' && !scope.includes(item.user_id)) {
      await finishItem(db, task.id, item.instance_id, 'failed', 'FORBIDDEN')
      continue
    }
    try {
      await mutateInstance(db, item.instance_id, { action: 'revoke' }, task.actor_id, item.version, undefined, record, {
        userScope: 'all',
        auditDetail: {
          source: task.grant_id ? 'mcp' : 'web',
          ...(task.grant_id ? { grantId: task.grant_id } : {}),
          taskId: task.id,
        },
      })
      await finishItem(db, task.id, item.instance_id, 'success', null)
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'CONFLICT'
      await finishItem(db, task.id, item.instance_id, 'failed', code)
    }
  }
  await db.prepare(`UPDATE mcp_plan_tasks SET state='completed' WHERE id=? AND state='running'
    AND NOT EXISTS (SELECT 1 FROM mcp_plan_task_items WHERE task_id=? AND state='queued')`).bind(task.id, task.id).run()
}

export function batchRevokeGuards(db: D1Database, targets: RevokeTarget[]) {
  if (!targets.length) return requireInBatch(db, '0')
  return requireInBatch(db, revokeSnapshotSql(targets.length), ...revokeSnapshotBinds(targets))
}
