import { sendMail } from '../accounts/email.js'
import { auditStatement } from './audit.js'
import type { ActionContext } from './actions/registry.js'
import { apiError } from '../platform/api-error.js'
import { activeGrant, activePlanGuard, approvalAddress, planAudit, requestDigest } from '../plans/admin-runtime.js'
import { planBatchAborted, requireInBatch } from '../plans/service.js'
import { recipients } from './service.js'
import { interpolate, templateDefaults, textHtml } from './templates.js'

export const broadcastActionId = 'mail_broadcasts_create'
export const broadcastPermission = 'mail.broadcasts.send'
export type BroadcastInput = { subject: string; body: string; target: 'all' | 'active' | 'expiring' }
type Audience = Awaited<ReturnType<typeof recipients>>
type Template = { subject: string; body: string }
type Approval = { id: string; grant_id: string; target_id: string; target_version: string; snapshot_json: string | null }

async function readTemplate(db: D1Database) {
  return await db.prepare("SELECT subject,body FROM mail_templates WHERE key='broadcast'").first<Template>() ?? templateDefaults.broadcast
}

async function audience(db: D1Database, target: BroadcastInput['target']) {
  const users = await recipients(db, target)
  return [...new Map(users.map(user => [user.id, user])).values()].sort((a, b) => a.id.localeCompare(b.id))
}

function userVersion(user: Pick<Audience[number], 'email' | 'username'>) {
  return requestDigest([user.email, user.username])
}

async function snapshot(db: D1Database, target: BroadcastInput['target']) {
  const [users, template] = await Promise.all([audience(db, target), readTemplate(db)])
  const digest = await requestDigest({
    users: users.map(({ id, email, username, expires_at }) => [id, email, username, expires_at]), template,
  })
  return { users, template, digest }
}

export async function previewBroadcast(context: ActionContext, input: BroadcastInput) {
  const { DB: db } = context.env
  const grant = await activeGrant(db, context.grantId, context.grantRevision)
  const { users, digest } = await snapshot(db, input.target)
  const count = users.filter(user => user.email).length
  const id = crypto.randomUUID()
  const expiresAt = Date.now() + 600_000
  await db.prepare(`INSERT INTO mcp_approvals
    (id,grant_id,action_id,target_id,parameter_digest,target_version,grant_revision,expires_at,snapshot_json)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(id, context.grantId, broadcastActionId, input.target, await requestDigest(input), digest,
      grant.revision, expiresAt, JSON.stringify({ target: input.target, count, subject: input.subject })).run()
  return { approvalId: id, approvalUrl: approvalAddress(grant.resource, id), expiresAt, count }
}

function expired() {
  return apiError(409, 'APPROVAL_EXPIRED', '审批失效，请重新预览')
}

export async function confirmBroadcast(db: D1Database, id: string, actor: { id: string; sessionVersion: number }) {
  const row = await db.prepare(`SELECT a.* FROM mcp_approvals a JOIN mcp_grants g ON g.id=a.grant_id
    WHERE a.id=? AND a.action_id=? AND g.admin_id=?`).bind(id, broadcastActionId, actor.id).first<Approval>()
  if (!row) throw expired()
  const { digest } = await snapshot(db, row.target_id as BroadcastInput['target'])
  if (digest !== row.target_version) throw expired()
  const now = Date.now()
  const result = await db.prepare(`UPDATE mcp_approvals SET approved_at=?,approved_by=?
    WHERE id=? AND action_id=? AND approved_at IS NULL AND consumed_at IS NULL AND expires_at>?
    AND EXISTS (SELECT 1 FROM mcp_grants g WHERE g.id=grant_id AND g.admin_id=? AND g.session_version=?
      AND g.revision=grant_revision AND g.revoked_at IS NULL AND g.paused_at IS NULL AND g.expires_at>?
      AND EXISTS (SELECT 1 FROM json_each(g.permissions) WHERE value=?))
    AND EXISTS (SELECT 1 FROM system_settings WHERE key='mcp_enabled' AND value='true')`)
    .bind(now, actor.id, id, broadcastActionId, now, actor.id, actor.sessionVersion, now, broadcastPermission).run()
  if (!result.meta.changes) throw expired()
}

export async function enqueueBroadcast(context: ActionContext, input: BroadcastInput, approvalId?: string) {
  const { DB: db } = context.env
  const now = Date.now()
  const { users, template, digest } = await snapshot(db, input.target)
  const items = await Promise.all(users.map(async user => ({
    userId: user.id, digest: await userVersion(user), hasEmail: Boolean(user.email), payload: { username: user.username },
  })))
  const id = approvalId ?? crypto.randomUUID()
  const guard = activePlanGuard(context, now)
  if (context.grantId) {
    guard.push(
      db.prepare(`UPDATE mcp_approvals SET consumed_at=?
        WHERE id=? AND action_id=? AND grant_id=? AND grant_revision=? AND target_id=? AND parameter_digest=?
        AND approved_by=? AND consumed_at IS NULL AND expires_at>? AND target_version=?`)
        .bind(now, approvalId, broadcastActionId, context.grantId, context.grantRevision,
          input.target, await requestDigest(input), context.principal.id, now, digest),
      requireInBatch(db, 'changes()=1'),
    )
  }
  try {
    await db.batch([
      ...guard,
      db.prepare(`INSERT INTO mail_broadcasts(id,subject,body,target,status,total,created_by,created_at)
        VALUES(?,?,?,?,'sending',?,?,?)`).bind(id, input.subject, input.body, input.target, items.length,
        context.principal.id, new Date(now).toISOString()),
      db.prepare(`INSERT INTO admin_mail_jobs (id,grant_id,grant_revision,actor_id,session_version,template_subject,template_body,created_at)
        VALUES (?,?,?,?,?,?,?,?)`).bind(id, context.grantId || null, context.grantId ? context.grantRevision : null,
          context.principal.id, context.principal.sessionVersion, template.subject, template.body, now),
      db.prepare(`INSERT INTO admin_mail_items(job_id,user_id,recipient_digest,payload,status)
        SELECT ?,json_extract(value,'$.userId'),json_extract(value,'$.digest'),json_extract(value,'$.payload'),
          CASE WHEN json_extract(value,'$.hasEmail') THEN 'pending' ELSE 'failed' END FROM json_each(?)`)
        .bind(id, JSON.stringify(items)),
      auditStatement(db, context.principal.id, broadcastActionId, 'mail_broadcast', id,
        { ...planAudit(context), target: input.target, count: items.filter(item => item.hasEmail).length }),
    ])
  } catch (error) {
    if (context.grantId && planBatchAborted(error)) throw expired()
    throw error
  }
  return id
}

const activeJob = `j.grant_id IS NULL OR EXISTS (SELECT 1 FROM mcp_grants g JOIN users u ON u.id=g.admin_id
  WHERE g.id=j.grant_id AND g.admin_id=j.actor_id AND g.revision=j.grant_revision AND g.session_version=j.session_version
  AND u.role='admin' AND u.enabled=1 AND u.deleted_at IS NULL AND u.session_version=j.session_version
  AND g.revoked_at IS NULL AND g.paused_at IS NULL AND g.expires_at>?
  AND EXISTS (SELECT 1 FROM json_each(g.permissions) WHERE value='mail.broadcasts.send')
  AND (SELECT value FROM system_settings WHERE key='mcp_enabled')='true')`

export async function deliverMailJob(db: D1Database, id: string, limit = 20) {
  const now = Date.now()
  const envelope = await db.prepare(`SELECT b.subject,b.body,j.template_subject,j.template_body,j.grant_id
    FROM admin_mail_jobs j JOIN mail_broadcasts b ON b.id=j.id WHERE j.id=?`).bind(id)
    .first<{ subject: string; body: string; template_subject: string; template_body: string; grant_id: string | null }>()
  if (!envelope) throw apiError(404, 'OBJECT_NOT_FOUND', '群发任务不存在')
  await db.batch([
    db.prepare(`UPDATE admin_mail_items SET status='needs_review'
      WHERE job_id=? AND status='sending' AND started_at<=?`).bind(id, now - 120_000),
    ...(envelope.grant_id ? [
      db.prepare(`UPDATE admin_mail_items SET status='cancelled' WHERE job_id=? AND status='pending'
        AND NOT EXISTS (SELECT 1 FROM admin_mail_jobs j WHERE j.id=? AND (${activeJob}))`).bind(id, id, now),
    ] : []),
  ])
  const { results } = await db.prepare(`SELECT user_id,recipient_digest,payload FROM admin_mail_items
    WHERE job_id=? AND status='pending' ORDER BY user_id LIMIT ?`).bind(id, limit)
    .all<{ user_id: string; recipient_digest: string; payload: string }>()
  for (const item of results) {
    const claim = await db.prepare(`UPDATE admin_mail_items SET status='sending',started_at=?
      WHERE job_id=? AND user_id=? AND status='pending'
      ${envelope.grant_id ? `AND EXISTS (SELECT 1 FROM admin_mail_jobs j WHERE j.id=? AND (${activeJob}))` : ''}`)
      .bind(Date.now(), id, item.user_id, ...(envelope.grant_id ? [id, Date.now()] : [])).run()
    if (!claim.meta.changes) continue
    const user = await db.prepare('SELECT email,username FROM users WHERE id=? AND deleted_at IS NULL')
      .bind(item.user_id).first<{ email: string | null; username: string }>()
    let status = 'cancelled'
    if (user?.email && await userVersion(user) === item.recipient_digest) {
      const { username } = JSON.parse(item.payload) as { username: string }
      const values = { subject: envelope.subject, body: envelope.body, username }
      const subject = interpolate(envelope.template_subject, values).replace(/[\r\n]+/g, ' ')
      const text = interpolate(envelope.template_body, values)
      const result = await sendMail({ to: user.email, subject, text, html: textHtml(text) },
        'broadcast-' + id + '-' + item.user_id).catch(() => null)
      status = result?.ok ? 'sent' : result && !result.provider ? 'failed' : 'needs_review'
    }
    await db.prepare("UPDATE admin_mail_items SET status=? WHERE job_id=? AND user_id=? AND status='sending'")
      .bind(status, id, item.user_id).run()
  }
  await db.prepare(`UPDATE mail_broadcasts SET
    sent=(SELECT count(*) FROM admin_mail_items WHERE job_id=? AND status='sent'),
    failed=(SELECT count(*) FROM admin_mail_items WHERE job_id=? AND status IN ('failed','needs_review','cancelled')),
    status=CASE WHEN EXISTS (SELECT 1 FROM admin_mail_items WHERE job_id=? AND status IN ('pending','sending')) THEN 'sending'
      WHEN NOT EXISTS (SELECT 1 FROM admin_mail_items WHERE job_id=? AND status<>'sent') THEN 'sent'
      WHEN EXISTS (SELECT 1 FROM admin_mail_items WHERE job_id=? AND status='sent') THEN 'partial' ELSE 'failed' END
    WHERE id=?`).bind(id, id, id, id, id, id).run()
  await db.prepare("UPDATE mail_broadcasts SET sent_at=? WHERE id=? AND status<>'sending' AND sent_at IS NULL")
    .bind(new Date().toISOString(), id).run()
  return readMailJob(db, id)
}

export async function readMailJob(db: D1Database, id: string) {
  const row = await db.prepare('SELECT id,status,total,sent,failed FROM mail_broadcasts WHERE id=?')
    .bind(id).first<{ id: string; status: 'sending' | 'sent' | 'partial' | 'failed'; total: number; sent: number; failed: number }>()
  if (!row) throw apiError(404, 'OBJECT_NOT_FOUND', '群发任务不存在')
  return row
}

export async function processMailJobs(db: D1Database) {
  const { results } = await db.prepare(`SELECT j.id FROM admin_mail_jobs j JOIN mail_broadcasts b ON b.id=j.id
    WHERE b.status='sending' ORDER BY j.created_at LIMIT 4`).all<{ id: string }>()
  for (const row of results) await deliverMailJob(db, row.id)
}

export async function stopMailJob(context: ActionContext, id: string) {
  const { DB: db } = context.env
  const job = await db.prepare('SELECT id FROM admin_mail_jobs WHERE id=? AND grant_id=? AND actor_id=?')
    .bind(id, context.grantId, context.principal.id).first()
  if (!job) throw apiError(404, 'OBJECT_NOT_FOUND', '群发任务不存在')
  await db.batch([
    ...activePlanGuard(context),
    db.prepare(`INSERT INTO audit_logs(id,actor_user_id,action,target_type,target_id,detail,created_at)
      SELECT ?,?,'mail_broadcast_cancel','mail_broadcast',?,?,?
      WHERE EXISTS (SELECT 1 FROM admin_mail_items WHERE job_id=? AND status='pending')`)
      .bind(crypto.randomUUID(), context.principal.id, id, JSON.stringify(planAudit(context)), new Date().toISOString(), id),
    db.prepare("UPDATE admin_mail_items SET status='cancelled' WHERE job_id=? AND status='pending'").bind(id),
  ])
}
