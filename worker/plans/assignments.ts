import { activityContext, writeActivity } from '../activity/events.js'
import { hasPlanAggregate, preparePlanToken } from './tokens.js'
import { z } from 'zod'
import { auditStatement } from '../admin/audit.js'
import type { DataEnv } from '../db/module-switch.js'
import { apiError, ApiError } from '../platform/api-error.js'
import { sha256Base64Url } from '../platform/hash.js'
import { subscriptionNotFound } from '../delivery/user-access.js'
import { expiryForSnapshot, snapshotConfig } from './snapshots.js'
import { planBatchAborted, prepareInstanceGrant, requireInBatch } from './service.js'

const identifier = z.string().min(1).max(512)
export const assignmentPreview = z.strictObject({
  planId: identifier, templateVersionId: identifier, userIds: z.array(identifier).min(1),
})
export const assignmentSubmit = assignmentPreview.extend({
  idempotencyKey: z.uuid(), remark: z.string().max(2000).nullable().optional(),
})
export const assignmentPage = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50), cursor: identifier.optional(),
})
type Input = z.infer<typeof assignmentPreview>
type Job = {
  id: string; snapshot_id: string; actor_id: string; state: string; input_fingerprint: string; remark: string | null
}

function targets(input: Input) {
  const ids = [...new Set(input.userIds)].sort()
  if (ids.length > 100) throw apiError(400, 'INVALID_INPUT', '每批最多选择 100 名用户')
  return ids
}

const privateOwner = `(SELECT owner_user_id FROM plan_definitions
  WHERE source_type='template' AND source_id=json_extract(s.config_json,'$.templateId'))`

export async function listAssignmentVersions(db: D1Database, planId: string) {
  const { results } = await db.prepare(`SELECT id,definition_version,template_version_id,created_at
    FROM p5_plan_snapshots WHERE plan_id=? ORDER BY created_at DESC,id`).bind(planId).all()
  return { versions: results }
}

export async function previewAssignment(db: D1Database, input: Input) {
  const ids = targets(input)
  const snapshot = await db.prepare(`SELECT s.*,p.enabled,p.archived_at,p.owner_user_id,${privateOwner} AS template_owner
    FROM p5_plan_snapshots s JOIN plan_definitions p ON p.id=s.plan_id
    WHERE s.id=? AND s.plan_id=?`).bind(input.templateVersionId,input.planId).first<{
      id: string; config_json: string; enabled: number; archived_at: string | null; owner_user_id: string | null; template_owner: string | null
    }>()
  if (!snapshot || [snapshot.owner_user_id,snapshot.template_owner].some(owner => owner !== null && ids.some(id => id !== owner))) {
    throw subscriptionNotFound()
  }
  if (!snapshot.enabled || snapshot.archived_at !== null) throw apiError(409, 'PLAN_NOT_ASSIGNABLE', '套餐不可分配')
  const { results } = await db.prepare(`SELECT id,username,enabled,deleted_at FROM users
    WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`).bind(JSON.stringify(ids))
    .all<{ id: string; username: string; enabled: number; deleted_at: string | null }>()
  const known = new Set(results.map(user => user.id))
  const unknown = ids.filter(id => !known.has(id))
  if (unknown.length) throw apiError(400, 'INVALID_INPUT', '部分用户不存在', { userIds: unknown })
  const candidates = results.map(user => ({
    userId: user.id, username: user.username,
    exclusionReason: user.enabled && user.deleted_at === null ? null : 'USER_UNAVAILABLE',
  }))
  const eligible = candidates.filter(candidate => !candidate.exclusionReason).length
  const config = snapshotConfig(snapshot.config_json)!
  return { snapshotId: snapshot.id, plan: { name: config.name, duration: config.duration },
    candidates, summary: { total: ids.length, eligible, excluded: ids.length - eligible } }
}

const jobConflict = () => apiError(409, 'ASSIGNMENT_CONFLICT', '批量分配请求冲突')
const jobView = (job: Pick<Job, 'id' | 'state'>) => ({ jobId: job.id, state: job.state })

export async function submitAssignment(db: D1Database, actor: string, input: z.infer<typeof assignmentSubmit>, requestId: string) {
  const ids = targets(input)
  const remark = input.remark ?? null
  const fingerprint = await sha256Base64Url(JSON.stringify([input.planId,input.templateVersionId,ids,remark]))
  const read = () => db.prepare('SELECT * FROM p5_assignment_jobs WHERE actor_id=? AND request_key=?')
    .bind(actor,input.idempotencyKey).first<Job>()
  const replay = (job: Job) => {
    if (job.input_fingerprint !== fingerprint) throw jobConflict()
    return { job: jobView(job), replayed: true }
  }
  const previous = await read()
  if (previous) return replay(previous)
  await previewAssignment(db,input)
  const now = Date.now()
  const id = crypto.randomUUID()
  const recent = 'SELECT count(*) AS count FROM p5_assignment_jobs WHERE actor_id=? AND created_at>?'
  const threshold = now - 600_000
  if ((await db.prepare(recent).bind(actor,threshold).first<number>('count') ?? 0) >= 5) {
    throw apiError(429, 'ASSIGNMENT_RATE_LIMITED', '批量分配过于频繁')
  }
  try {
    await db.batch([
      requireInBatch(db, `(${recent})<5 AND NOT EXISTS (SELECT 1 FROM p5_assignment_jobs WHERE actor_id=? AND request_key=?)`,
        actor,threshold,actor,input.idempotencyKey),
      db.prepare(`INSERT INTO p5_assignment_jobs VALUES (?,?,?,?,?,?,?,'queued')`)
        .bind(id,actor,input.templateVersionId,input.idempotencyKey,fingerprint,remark,now),
      db.prepare(`INSERT INTO p5_assignment_items(job_id,user_id,state,target_session_version)
        SELECT ?,u.id,'queued',CASE WHEN u.enabled=1 AND u.deleted_at IS NULL THEN u.session_version END
        FROM json_each(?) j LEFT JOIN users u ON u.id=j.value`).bind(id,JSON.stringify(ids)),
      auditStatement(db,actor,'plan.assignment.create','assignment_job',id,{ requestId, after: 'queued', planId: input.planId, snapshotId: input.templateVersionId, total: ids.length }),
    ])
  } catch (error) {
    if (!planBatchAborted(error)) throw error
    const concurrent = await read()
    if (concurrent) return replay(concurrent)
    throw apiError(429, 'ASSIGNMENT_RATE_LIMITED', '批量分配过于频繁')
  }
  return { job: { jobId: id, state: 'queued' }, replayed: false }
}

async function ownedJob(db: D1Database, actor: string, id: string) {
  const job = await db.prepare('SELECT * FROM p5_assignment_jobs WHERE id=? AND actor_id=?').bind(id,actor).first<Job>()
  if (!job) throw subscriptionNotFound()
  return job
}

export async function readAssignment(db: D1Database, actor: string, id: string, limit: number, cursor?: string) {
  const [jobs, counts, items] = await db.batch([
    db.prepare('SELECT id,state FROM p5_assignment_jobs WHERE id=? AND actor_id=?').bind(id,actor),
    db.prepare(`SELECT i.state,count(*) AS count FROM p5_assignment_items i JOIN p5_assignment_jobs j ON j.id=i.job_id
      WHERE i.job_id=? AND j.actor_id=? GROUP BY i.state`).bind(id,actor),
    db.prepare(`SELECT i.user_id,i.state,i.instance_id,i.error_code,i.finished_at
      FROM p5_assignment_items i JOIN p5_assignment_jobs j ON j.id=i.job_id
      WHERE i.job_id=? AND j.actor_id=? AND i.user_id>? ORDER BY i.user_id LIMIT ?`)
      .bind(id,actor,cursor ?? '',limit+1),
  ])
  const job = jobs.results[0] as Pick<Job, 'id' | 'state'> | undefined
  if (!job) throw subscriptionNotFound()
  const rows = items.results as { user_id: string }[]
  return { ...jobView(job), counts: Object.assign({ queued: 0, success: 0, failed: 0, cancelled: 0 },
    Object.fromEntries((counts.results as { state: string; count: number }[]).map(row => [String(row.state),row.count]))),
    items: rows.slice(0,limit), nextCursor: rows.length > limit ? rows[limit-1].user_id : null }
}

export async function cancelAssignment(db: D1Database, actor: string, id: string, requestId: string) {
  await ownedJob(db,actor,id)
  const cancellable = `id=? AND state IN ('queued','running')
    AND EXISTS (SELECT 1 FROM p5_assignment_items WHERE job_id=p5_assignment_jobs.id AND state='queued')`
  await db.batch([
    db.prepare(`INSERT INTO audit_logs(id,actor_user_id,action,target_type,target_id,detail,created_at)
      SELECT ?,actor_id,'plan.assignment.cancel','assignment_job',id,
        json_object('requestId',?,'before',state,'after','cancelled'),?
      FROM p5_assignment_jobs WHERE ${cancellable}`).bind(crypto.randomUUID(),requestId,new Date().toISOString(),id),
    db.prepare(`UPDATE p5_assignment_jobs SET state='cancelled' WHERE ${cancellable}`).bind(id),
    db.prepare(`UPDATE p5_assignment_items SET state='cancelled',finished_at=?
      WHERE job_id=? AND state='queued' AND EXISTS (SELECT 1 FROM p5_assignment_jobs WHERE id=? AND state='cancelled')`)
      .bind(Date.now(),id,id),
  ])
  return jobView(await ownedJob(db,actor,id))
}

const queuedItem = `EXISTS (SELECT 1 FROM p5_assignment_items i JOIN p5_assignment_jobs j ON j.id=i.job_id
  WHERE i.job_id=? AND i.user_id=? AND i.state='queued' AND j.state='running')`
const eligibleUser = 'EXISTS (SELECT 1 FROM users WHERE id=? AND enabled=1 AND deleted_at IS NULL AND session_version=?)'
const eligiblePlan = `EXISTS (SELECT 1 FROM p5_plan_snapshots s JOIN plan_definitions p ON p.id=s.plan_id
  WHERE s.id=? AND p.enabled=1 AND p.archived_at IS NULL AND (p.owner_user_id IS NULL OR p.owner_user_id=?)
  AND coalesce(${privateOwner},?)=?)`

type Target = { user_id: string; target_session_version: number | null }

async function executeItem(env: DataEnv, job: Job, item: Target, planId: string, config: NonNullable<ReturnType<typeof snapshotConfig>>) {
  const db = env.DB
  const userId = item.user_id
  const now = Date.now()
  const stamp = new Date(now).toISOString()
  const detail = { requestId: job.id, jobId: job.id, userId, planId }
  const userCheck = [userId,item.target_session_version] as const
  const planCheck = [job.snapshot_id,userId,userId,userId] as const
  const availability = () => db.prepare(`SELECT ${eligibleUser} AS user_ok,${eligiblePlan} AS plan_ok`)
    .bind(...userCheck,...planCheck).first<{ user_ok: number; plan_ok: number }>()
  const failure = (status: Awaited<ReturnType<typeof availability>>) =>
    !status?.user_ok ? 'USER_UNAVAILABLE' : !status.plan_ok ? 'PLAN_NOT_ASSIGNABLE' : null
  let errorCode = failure(await availability())
  if (!errorCode) {
    try {
      const grant = await prepareInstanceGrant(env,{
        userId,planId,snapshotId: job.snapshot_id,startsAt: now,expiresAt: expiryForSnapshot(now,config.duration),
        source: 'admin',sourceId: `${job.id}:${userId}`,remark: job.remark,actor: job.actor_id,
        action: 'plan.assignment.grant',detail,stamp,
      })
      const aggregate = await hasPlanAggregate(db,userId) ? null : (await preparePlanToken(env,{ userId, instanceId: null },stamp)).row
      await db.batch([
        requireInBatch(db,`${queuedItem} AND ${eligibleUser} AND ${eligiblePlan}`,job.id,userId,...userCheck,...planCheck),
        ...grant.statements,
        ...(aggregate ? [db.prepare(`INSERT INTO subscription_tokens(id,scope,user_id,token_digest,token_ciphertext,created_at)
          SELECT ?,'aggregate',?,?,?,? WHERE NOT EXISTS (
            SELECT 1 FROM subscription_tokens WHERE user_id=? AND scope='aggregate'
          )`).bind(aggregate.id,userId,aggregate.token_digest,aggregate.token_ciphertext,stamp,userId)] : []),
        db.prepare(`UPDATE p5_assignment_items SET state='success',instance_id=?,finished_at=? WHERE job_id=? AND user_id=?`)
          .bind(grant.row.id,now,job.id,userId),
        auditStatement(db,job.actor_id,'plan.assignment.item','assignment_job',job.id,
          { ...detail, before: 'queued', after: 'success', instanceId: grant.row.id },stamp),
      ])
      await writeActivity(db, activityContext(job.id), { type: 'user_plan.assigned', actorId: job.actor_id,
        actorType: 'admin', subjectUserId: userId, resourceType: 'user_plan', resourceId: grant.row.id,
        details: { planName: config.name, expiresAt: grant.row.expires_at } })
      return
    } catch (error) {
      if (error instanceof ApiError && error.code === 'INVALID_DURATION') errorCode = 'PLAN_NOT_ASSIGNABLE'
      else {
        if (!planBatchAborted(error) && !(error instanceof Error && /constraint failed/i.test(error.message))) throw error
        errorCode = failure(await availability()) ?? 'ASSIGNMENT_CONFLICT'
      }
    }
  }
  await db.batch([
    db.prepare(`UPDATE p5_assignment_items SET state='failed',error_code=?,finished_at=? WHERE job_id=? AND user_id=?
      AND ${queuedItem}`).bind(errorCode,now,job.id,userId,job.id,userId),
    auditStatement(db,job.actor_id,'plan.assignment.item','assignment_job',job.id,
      { ...detail, before: 'queued', after: 'failed', errorCode },stamp,true),
  ])
}

export async function runAssignments(env: DataEnv) {
  const db = env.DB
  if (!await db.prepare("SELECT 1 FROM sqlite_schema WHERE name='p5_assignment_jobs'").first()) return
  await db.batch([
    db.prepare(`UPDATE p5_assignment_jobs SET state='running' WHERE id=(
      SELECT id FROM p5_assignment_jobs WHERE state='queued' ORDER BY created_at,id LIMIT 1
    ) AND NOT EXISTS (SELECT 1 FROM p5_assignment_jobs WHERE state='running')`),
    db.prepare(`INSERT INTO audit_logs(id,actor_user_id,action,target_type,target_id,detail,created_at)
      SELECT ?,actor_id,'plan.assignment.start','assignment_job',id,
        json_object('requestId',id,'before','queued','after','running'),?
      FROM p5_assignment_jobs WHERE changes()=1 AND state='running'`).bind(crypto.randomUUID(),new Date().toISOString()),
  ])
  const job = await db.prepare(`SELECT j.*,s.plan_id,s.config_json FROM p5_assignment_jobs j JOIN p5_plan_snapshots s
    ON s.id=j.snapshot_id WHERE j.state='running'`).first<Job & { plan_id: string; config_json: string }>()
  if (!job) return
  const config = snapshotConfig(job.config_json)!
  const { results } = await db.prepare(`SELECT user_id,target_session_version FROM p5_assignment_items
    WHERE job_id=? AND state='queued' ORDER BY user_id LIMIT 10`)
    .bind(job.id).all<Target>()
  for (const item of results) await executeItem(env,job,item,job.plan_id,config)
  await db.batch([
    db.prepare(`UPDATE p5_assignment_jobs SET state='completed' WHERE id=? AND state='running'
      AND NOT EXISTS (SELECT 1 FROM p5_assignment_items WHERE job_id=? AND state='queued')`).bind(job.id,job.id),
    auditStatement(db,job.actor_id,'plan.assignment.complete','assignment_job',job.id,
      { requestId: job.id, before: 'running', after: 'completed' },undefined,true),
  ])
}
