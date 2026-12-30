import { auditStatement } from '../admin/audit.js'
import type { DataEnv } from '../db/module-switch.js'
import { createToken } from '../delivery/service.js'
import { subscriptionNotFound } from '../delivery/user-access.js'
import { DomainService } from '../domains/domain-service.js'
import { apiError } from '../platform/api-error.js'
import { decryptText, encryptedValueSchema, hashToken, randomToken, readCryptoMaterial } from '../platform/crypto.js'
import { sha256Base64Url } from '../platform/hash.js'
import { activationAllowed } from './activation-state.js'
import { EntitlementNotFound, EntitlementResolver, planUserEnabled, readPlanUser } from './entitlements.js'
import { planBatchAborted, requireInBatch } from './service.js'

type Status = 'invited' | 'active' | 'removed' | 'declined' | 'expired'
type Membership = {
  id: string; instance_id: string; owner_user_id: string; member_user_id: string; status: Status;
  invited_at: number; invite_expires_at: number; accepted_at: number | null; ended_at: number | null; version: number
}
type MemberView = ReturnType<typeof view>
type Action = 'invite' | 'accept' | 'decline' | 'leave' | 'remove' | 'admin_remove'
type Change = { actor: string; key: string; requestId: string; auditDetail?: Record<string, unknown> }
const invitePeriod = 7 * 24 * 60 * 60 * 1000
const view = (row: Membership, now: number) => ({
  membershipId: row.id, instanceId: row.instance_id,
  status: row.status === 'invited' && row.invite_expires_at <= now ? 'expired' : row.status,
  invitedAt: row.invited_at, inviteExpiresAt: row.invite_expires_at, acceptedAt: row.accepted_at,
  endedAt: row.ended_at ?? (row.status === 'invited' && row.invite_expires_at <= now ? row.invite_expires_at : null),
  version: row.version,
})

const instanceScope = `FROM user_plans i JOIN plan_definitions p ON p.id=i.plan_id
  LEFT JOIN p5_plan_snapshots s ON s.id=i.p5_snapshot_id AND s.plan_id=i.plan_id
  WHERE i.id=? AND (p.owner_user_id IS NULL OR p.owner_user_id=i.user_id)`
const enabledAccounts = `(SELECT count(*) FROM users WHERE id IN (?,?) AND enabled=1 AND deleted_at IS NULL)=2`
const effectiveInstance = `EXISTS (SELECT 1 ${instanceScope} AND i.user_id=? AND s.sharing_allowed=1
  AND i.status='active' AND p.enabled=1 AND p.archived_at IS NULL AND i.starts_at<=?
  AND (i.expires_at IS NULL OR i.expires_at>?) AND ${activationAllowed('i.id')})`
function canShare(db: D1Database, instance: string, owner: string, member: string, now: number) {
  return db.prepare(`SELECT ${effectiveInstance} AND ${enabledAccounts} AS allowed`)
    .bind(instance,owner,now,now,owner,member).first<number>('allowed')
}

const sharingDisabled = () => apiError(409, 'SHARING_DISABLED', '此套餐版本未开放共享')
const membershipConflict = () => apiError(409, 'MEMBERSHIP_CONFLICT', '成员状态已变更，请刷新后重试')
const unavailable = () => apiError(409, 'INSTANCE_UNAVAILABLE', '套餐或账号当前不可共享')

async function ownedScope(db: D1Database, instance: string, owner: string | null) {
  const result = await db.prepare(`SELECT i.user_id,s.sharing_allowed ${instanceScope}
    AND (? IS NULL OR i.user_id=?)`).bind(instance,owner,owner).first<{ user_id: string; sharing_allowed: number | null }>()
  if (!result) throw subscriptionNotFound()
  return result
}

async function replay(db: D1Database, change: Change, action: Action, fingerprint: string) {
  const row = await db.prepare('SELECT action,fingerprint,result_json FROM p5_membership_requests WHERE actor_id=? AND request_key=?')
    .bind(change.actor,change.key).first<{ action: Action; fingerprint: string; result_json: string }>()
  if (!row) return null
  if (row.action !== action || row.fingerprint !== fingerprint) throw membershipConflict()
  return JSON.parse(row.result_json) as MemberView
}

const unusedKey = 'NOT EXISTS (SELECT 1 FROM p5_membership_requests WHERE actor_id=? AND request_key=?)'

function record(db: D1Database, change: Change, row: Membership, action: Action, fingerprint: string, now: number, before: Status | null) {
  return [
    db.prepare('INSERT INTO p5_membership_requests VALUES (?,?,?,?,?,?,?)')
      .bind(change.actor,change.key,row.id,action,fingerprint,JSON.stringify(view(row,now)),now),
    auditStatement(db,change.actor,`plan.membership.${action}`,'subscription_membership',row.id,{
      requestId: change.requestId, instanceId: row.instance_id, memberUserId: row.member_user_id,
      before, after: row.status, ...(action === 'admin_remove' ? { reasonProvided: true } : {}),
      ...change.auditDetail,
    }),
  ]
}

export async function listMembers(db: D1Database, instance: string, owner: string | null) {
  const scope = await ownedScope(db,instance,owner)
  const { results } = await db.prepare(`SELECT m.*,u.username FROM p5_subscription_memberships m JOIN users u ON u.id=m.member_user_id
    WHERE m.instance_id=? ORDER BY m.invited_at DESC,m.id`).bind(instance).all<Membership & { username: string }>()
  const now = Date.now()
  const members = results.map(row => ({ ...view(row,now), memberUserId: row.member_user_id, username: row.username }))
  if (owner !== null) return { sharingAllowed: scope.sharing_allowed === 1, members }
  const { results: audit } = await db.prepare(`SELECT a.action,a.actor_user_id,a.target_id,a.detail,a.created_at FROM audit_logs a
    JOIN p5_subscription_memberships m ON m.id=a.target_id WHERE m.instance_id=? AND a.target_type='subscription_membership'
    ORDER BY a.created_at DESC,a.id LIMIT 100`).bind(instance).all()
  return { sharingAllowed: scope.sharing_allowed === 1, members, audit }
}

const liveStatus = "(status='active' OR (status='invited' AND invite_expires_at>?))"
async function inviteRules(db: D1Database, instance: string, owner: string, member: string, now: number) {
  if (!await canShare(db,instance,owner,member,now)) throw unavailable()
  if (await db.prepare(`SELECT 1 FROM p5_subscription_memberships WHERE instance_id=? AND member_user_id=? AND ${liveStatus}`)
    .bind(instance,member,now).first()) throw apiError(409,'MEMBER_ALREADY_INVITED','该用户已有有效成员关系')
  const count = await db.prepare(`SELECT count(*) AS count FROM p5_subscription_memberships WHERE instance_id=? AND ${liveStatus}`)
    .bind(instance,now).first<number>('count')
  if (Number(count) >= 5) throw apiError(409,'MEMBER_LIMIT','最多允许 5 名成员')
}

export async function inviteMember(db: D1Database, instance: string, member: string, change: Change) {
  const owner = change.actor
  const scope = await ownedScope(db,instance,owner)
  if (member === owner || !await readPlanUser(db,member)) throw subscriptionNotFound()
  const fingerprint = await sha256Base64Url(JSON.stringify([instance,member]))
  const prior = await replay(db,change,'invite',fingerprint)
  if (prior) return { result: prior, replayed: true }
  if (scope.sharing_allowed !== 1) throw sharingDisabled()
  const now = Date.now()
  await inviteRules(db,instance,owner,member,now)
  const row: Membership = {
    id: crypto.randomUUID(), instance_id: instance, owner_user_id: owner, member_user_id: member,
    status: 'invited', invited_at: now, invite_expires_at: now+invitePeriod, accepted_at: null, ended_at: null, version: 1,
  }
  try {
    await db.batch([
      requireInBatch(db,`${effectiveInstance} AND ${enabledAccounts} AND ${unusedKey}
        AND (SELECT count(*) FROM p5_subscription_memberships WHERE instance_id=? AND ${liveStatus})<5
        AND NOT EXISTS (SELECT 1 FROM p5_subscription_memberships WHERE instance_id=? AND member_user_id=? AND ${liveStatus})`,
        instance,owner,now,now,owner,member,owner,change.key,instance,now,instance,member,now),
      ...expireStatements(db,now,[instance],change.requestId),
      db.prepare(`INSERT INTO p5_subscription_memberships VALUES (?,?,?,?,'invited',?,?,NULL,NULL,1)`)
        .bind(row.id,instance,owner,member,now,row.invite_expires_at),
      ...record(db,change,row,'invite',fingerprint,now,null),
    ])
  } catch (error) {
    if (!planBatchAborted(error)) throw error
    const previous = await replay(db,change,'invite',fingerprint)
    if (previous) return { result: previous, replayed: true }
    await inviteRules(db,instance,owner,member,now)
    throw membershipConflict()
  }
  return { result: view(row,now), replayed: false }
}

function expireStatements(db: D1Database, now: number, instances: string[], requestId: string) {
  const due = `instance_id IN (${instances.map(() => '?').join(',')}) AND status='invited' AND invite_expires_at<=?`
  return [
    db.prepare(`INSERT INTO audit_logs(id,actor_user_id,action,target_type,target_id,detail,created_at)
      SELECT 'p5-expire:'||id,owner_user_id,'plan.membership.expire','subscription_membership',id,
      json_object('requestId',?,'instanceId',instance_id,'before','invited','after','expired'),?
      FROM p5_subscription_memberships WHERE ${due}`).bind(requestId,new Date(now).toISOString(),...instances,now),
    db.prepare(`UPDATE p5_subscription_memberships SET status='expired',ended_at=invite_expires_at,version=version+1
      WHERE ${due}`).bind(...instances,now),
  ]
}

export async function expireInvitations(db: D1Database) {
  if (!await membershipStorage(db)) return
  const now = Date.now()
  const { results } = await db.prepare(`SELECT DISTINCT instance_id FROM p5_subscription_memberships
    WHERE status='invited' AND invite_expires_at<=? LIMIT 50`).bind(now).all<{ instance_id: string }>()
  if (!results.length) return
  await db.batch(expireStatements(db,now,results.map(row => row.instance_id),crypto.randomUUID()))
}

const membershipStorage = (db: D1Database) =>
  db.prepare("SELECT 1 FROM sqlite_schema WHERE name='p5_membership_tokens'").first()

export function readMembership(db: D1Database, membership: string, member: string) {
  return db.prepare('SELECT * FROM p5_subscription_memberships WHERE id=? AND member_user_id=?')
    .bind(membership,member).first<Membership>()
}

async function memberToken(env: DataEnv, membership: string, now: number) {
  const raw = randomToken()
  const { tokenHash, encryptedToken } = await createToken(env.DATA,raw)
  const db = env.DB
  const hasDelivery = await db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='delivery_subscriptions'").first()
  return [
    ...(hasDelivery ? [requireInBatch(db, 'NOT EXISTS (SELECT 1 FROM delivery_subscriptions WHERE token_hash=?)', tokenHash)] : []),
    db.prepare(`INSERT INTO p5_membership_tokens(id,membership_id,token_digest,token_ciphertext,created_at)
      VALUES (?,?,?,?,?)`).bind(crypto.randomUUID(),membership,tokenHash,JSON.stringify(encryptedToken),now),
  ]
}

export async function changeMembership(env: DataEnv, membership: string, action: Exclude<Action,'invite'>,
  change: Change, instance?: string, reason?: string, statements: D1PreparedStatement[] = []) {
  const { DB: db } = env
  const removal = action === 'remove' || action === 'admin_remove'
  const row = removal
    ? await db.prepare(`SELECT * FROM p5_subscription_memberships WHERE id=? AND instance_id=? AND (? IS NULL OR owner_user_id=?)`)
      .bind(membership,instance ?? null,action === 'remove' ? change.actor : null,change.actor).first<Membership>()
    : await readMembership(db,membership,change.actor)
  if (!row) throw subscriptionNotFound()
  const fingerprint = await sha256Base64Url(JSON.stringify([row.id,reason ?? null]))
  const prior = await replay(db,change,action,fingerprint)
  if (prior) return prior
  const now = Date.now()
  const accepting = action === 'accept'
  const requiresInvite = accepting || action === 'decline'
  if (view(row,now).status === 'expired') throw apiError(409,'INVITATION_EXPIRED','邀请已过期')
  if (removal && row.status === 'removed') return view(row,now)
  if (requiresInvite ? row.status !== 'invited' : row.status !== 'active' && !(removal && row.status === 'invited')) throw membershipConflict()
  if (accepting && !await canShare(db,row.instance_id,row.owner_user_id,row.member_user_id,now)) throw unavailable()
  const after: Membership = { ...row, version: row.version+1, status: accepting ? 'active' : action === 'decline' ? 'declined' : 'removed',
    accepted_at: accepting ? now : row.accepted_at, ended_at: accepting ? null : now }
  try {
    await db.batch([
      requireInBatch(db,`EXISTS (SELECT 1 FROM p5_subscription_memberships WHERE id=? AND version=?
        AND (status<>'invited' OR invite_expires_at>?)) AND ${unusedKey}
        ${accepting ? `AND ${effectiveInstance} AND ${enabledAccounts}` : ''}`,row.id,row.version,now,change.actor,change.key,
        ...(accepting ? [row.instance_id,row.owner_user_id,now,now,row.owner_user_id,row.member_user_id] : [])),
      db.prepare(`UPDATE p5_subscription_memberships SET status=?,accepted_at=?,ended_at=?,version=? WHERE id=?`)
        .bind(after.status,after.accepted_at,after.ended_at,after.version,row.id),
      ...(accepting ? await memberToken(env,row.id,now) : []),
      ...record(db,change,after,action,fingerprint,now,row.status),
      ...statements,
    ])
  } catch (error) {
    if (!planBatchAborted(error) && !(error instanceof Error && /P5_TOKEN_CONFLICT|UNIQUE constraint failed/.test(error.message))) throw error
    const previous = await replay(db,change,action,fingerprint)
    if (previous) return previous
    throw membershipConflict()
  }
  return view(after,now)
}

export async function listSharedPlans(db: D1Database, member: string) {
  const { results } = await db.prepare(`SELECT m.*,json_extract(s.config_json,'$.name') AS name,i.expires_at
    FROM p5_subscription_memberships m JOIN user_plans i ON i.id=m.instance_id
    JOIN p5_plan_snapshots s ON s.id=i.p5_snapshot_id AND s.plan_id=i.plan_id
    WHERE m.member_user_id=? ORDER BY m.invited_at DESC,m.id`)
    .bind(member).all<Membership & { name: string; expires_at: number | null }>()
  const now = Date.now()
  return { items: results.map(row => ({ ...view(row,now), name: row.name, expiresAt: row.expires_at })) }
}

type MemberCredential = { membershipId: string; ownerId: string; memberId: string; instanceId: string; token_digest: string; token_ciphertext: string | null }
async function authorizedCredential(db: D1Database, lookup: { digest: string } | { membership: string; member: string }, effective = true) {
  if ('digest' in lookup && !await membershipStorage(db)) return null
  const now = Date.now()
  const byDigest = 'digest' in lookup
  return db.prepare(`SELECT m.id AS membershipId,m.owner_user_id AS ownerId,m.member_user_id AS memberId,
    m.instance_id AS instanceId,t.token_digest,t.token_ciphertext
    FROM p5_membership_tokens t JOIN p5_subscription_memberships m ON m.id=t.membership_id
    WHERE ${byDigest ? 't.token_digest=?' : 'm.id=? AND m.member_user_id=?'} AND t.revoked_at IS NULL AND m.status='active'
    ${effective ? `AND ${effectiveInstance.replace('i.id=?','i.id=m.instance_id').replace('i.user_id=?','i.user_id=m.owner_user_id')}
    AND ${enabledAccounts.replace('?,?','m.owner_user_id,m.member_user_id')}` : ''}`).bind(
      ...(byDigest ? [lookup.digest] : [lookup.membership,lookup.member]), ...(effective ? [now, now] : []),
    ).first<MemberCredential>()
}

export async function readMemberScope(db: D1Database, digest: string) {
  const row = await authorizedCredential(db,{ digest })
  return row ? { scope: 'member' as const, instanceId: row.instanceId, ownerId: row.ownerId, memberId: row.memberId } : null
}

export function readMemberAttribution(db: D1Database, digest: string) {
  return authorizedCredential(db, { digest }, false)
}

export async function memberLink(env: DataEnv, membership: string, member: string) {
  if (!await readMembership(env.DB,membership,member)) throw subscriptionNotFound()
  const row = await authorizedCredential(env.DB,{ membership,member })
  if (!row?.token_ciphertext) throw unavailable()
  const origin = await new DomainService(env.DB).getOrigin('subscription')
  if (!origin) throw unavailable()
  const raw = await decryptText(encryptedValueSchema.parse(JSON.parse(row.token_ciphertext)),
    (await readCryptoMaterial(env.DATA)).encryptionKey)
  if (await hashToken(raw) !== row.token_digest) throw subscriptionNotFound()
  if (!await authorizedCredential(env.DB,{ membership,member })) throw unavailable()
  return { subscriptionUrl: `${origin}/sub/${raw}` }
}

export async function memberNodes(db: D1Database, membership: string, member: string) {
  if (!await readMembership(db,membership,member)) throw subscriptionNotFound()
  const row = await authorizedCredential(db,{ membership,member })
  if (!row) throw unavailable()
  const owner = await readPlanUser(db,row.ownerId)
  if (!planUserEnabled(owner)) throw unavailable()
  try {
    const { nodes } = await new EntitlementResolver(db).resolve(owner,row.instanceId,Date.now(),false,false)
    if (!await authorizedCredential(db,{ membership,member })) throw unavailable()
    return { nodes: nodes.map(({ displayName, protocol }) => ({ displayName, protocol })) }
  } catch (error) {
    if (error instanceof EntitlementNotFound) throw unavailable()
    throw error
  }
}

export async function revokeMemberStatements(db: D1Database, instance: string, actor: string, now: number) {
  if (!await membershipStorage(db)) return []
  const requestId = crypto.randomUUID()
  const live = "instance_id=? AND status IN ('invited','active')"
  return [
    db.prepare(`INSERT INTO audit_logs(id,actor_user_id,action,target_type,target_id,detail,created_at)
      SELECT 'p5-revoke:'||id,?,'plan.membership.instance_revoke','subscription_membership',id,
      json_object('requestId',?,'instanceId',instance_id,'before',status,'after','removed'),?
      FROM p5_subscription_memberships WHERE ${live}`).bind(actor,requestId,new Date(now).toISOString(),instance),
    db.prepare(`UPDATE p5_subscription_memberships SET status='removed',ended_at=?,version=version+1
      WHERE ${live}`).bind(now,instance),
  ]
}
